// Route table: what an app token reaches, alone and through its owner agent.

import { describe, it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import {
  appIdentityFromToken,
  type AppOwnerAgentResolver,
  type AppTokenStore,
} from "../app-tokens.ts";
import {
  userCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

// --- APP scope reaches EXACTLY THE APP-SELF ROUTES ---------------------------
//
// The invariant that bounds what an app token is worth: of every route in the
// table, an app identity authorizes the app-self message route and the two app
// pager routes. Walked
// over the whole table rather than asserted per route, so a route added later -
// or an existing one whose guard is loosened - trips this without anyone
// remembering to think about apps.
//
// The allowlist below is the ONLY place a route becomes reachable by an app, and
// editing it is meant to feel like a decision. It grew from [] to one entry when
// app-to-agent messaging landed, and to three when apps could page their owner
// (PM ruling, pager loop P3), and to eight when apps could open asks (Nil,
// 2026-10-31, task 1f453011), and an app reports its messages for its owner's
// Messages page (Nil, 2026-12-28, task eea114cc); anything joining it should have as much argument
// behind it as that did.

const APP_REACHABLE_OPIDS = [
  "apps.sendMessage",
  "apps.reportMessages",
  "pager.appRaise",
  "pager.appResolve",
  "asks.appCreate",
  "asks.appList",
  "asks.appGet",
  "asks.appEdit",
  "asks.appDelete",
];

describe("route table: an APP identity authorizes exactly the app-self routes", () => {
  // Maximally permissive deps: every room accessible, every ownership lookup
  // answering with the app's own owner. Anything that gets through here got
  // through on scope, which is the only thing that should ever gate an app.
  const generousDeps: GuardDeps = {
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
  const appIdentity: Identity = {
    scope: "app",
    userId: "u-owner",
    appName: "hello",
    role: "member",
    capabilities: appCapabilities(null),
  };
  // Every OTHER scope, each carrying its real capability set and the SAME owner
  // id the app has - so a pass below could only ever come from scope or
  // capability, not from an ownership coincidence.
  const ownerIdentity: Identity = {
    scope: "user",
    userId: "u-owner",
    role: "owner",
    capabilities: userCapabilities(),
  };
  const memberIdentity: Identity = {
    scope: "user",
    userId: "u-owner",
    role: "member",
    capabilities: userCapabilities(),
  };
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u-owner",
    agentId: "a-1",
    role: "member",
    capabilities: agentCapabilities(false),
  };
  const privilegedAgentIdentity: Identity = {
    scope: "agent",
    userId: "u-owner",
    agentId: "a-1",
    role: "member",
    capabilities: agentCapabilities(true),
  };
  const runIdentity: Identity = {
    scope: "cron-run",
    userId: "u-owner",
    cronjobId: "j1",
    runId: "run-1",
    role: "member",
    capabilities: runCapabilities(),
  };

  it("denies every API route but the app-self routes", () => {
    const allowed: string[] = [];
    for (const r of API_ROUTES) {
      if (r.auth.kind === "public") continue;
      const outcome = runAuthorize(
        r.auth,
        appIdentity,
        {
          id: "a-1",
          name: "hello",
          username: "alice",
          roomId: "r1",
          sessionPrefix: "abc",
          cronjobId: "j1",
          runId: "run-1",
          taskId: "t1",
          scheduledId: "s1",
        },
        { senderAgentId: "a-1", roomId: "r1" },
        generousDeps,
      );
      if (outcome.ok) allowed.push(r.opId);
    }
    // Named in the failure rather than counted, so a break says WHICH route.
    expect(allowed).toEqual(APP_REACHABLE_OPIDS);
  });

  // The other half of the same invariant, and the reason the list above is not
  // just "whatever the table happens to allow": each app-self route must be
  // reachable by an app and by NOTHING else. A guard swapped for
  // `authenticated` passes the test above and fails here (app:message handed
  // to agents is caught by identity-tokens.test.ts, which pins each set). The
  // pager routes lean on appScope alone, since agents hold pager:raise too.
  it("and those routes are reachable by an app identity ONLY", () => {
    for (const opId of APP_REACHABLE_OPIDS) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      for (const other of [
        { label: "office owner", identity: ownerIdentity },
        { label: "member", identity: memberIdentity },
        { label: "agent", identity: agentIdentity },
        { label: "privileged agent", identity: privilegedAgentIdentity },
        { label: "cron run", identity: runIdentity },
      ]) {
        expect({
          opId,
          label: other.label,
          outcome: runAuthorize(
            route.auth,
            other.identity,
            {},
            undefined,
            generousDeps,
          ),
        }).toEqual({
          opId,
          label: other.label,
          outcome: { ok: false, status: 403, code: "forbidden" },
        });
      }
    }
  });

  it("is denied for the RIGHT reason - 403, not 401 (isomux knows whose token it is)", () => {
    const someRoute = API_ROUTES.find((r) => r.opId === "apps.list")!;
    expect(
      runAuthorize(someRoute.auth, appIdentity, {}, undefined, generousDeps),
    ).toEqual({ ok: false, status: 403, code: "forbidden" });
  });
});

// --- an APP has its live OWNER AGENT's reach --------------------------------
//
// Nil, 2026-10-18: an app has the exact reach of the agent that owns it, read
// live, except for the routes below (Lead ruling, task c0204eb6). Walked over the
// whole table with identities built by the shipping resolver, so the
// manager-match and killed-owner branches are the ones under test.

// Allowed to the owner agent, refused to its app: the app would be recorded as
// a member or as the agent, or the route acts in the agent's own chat,
// session, outbox or token.
const APP_REFUSED_OPIDS = [
  // No chat, session, outbox or token of its own.
  "agents.readFile",
  "agents.diff",
  "agents.editFile",
  "agents.terminalCommand",
  "agents.endCall",
  "agents.secretRequest",
  "agents.sudoRequest",
  "agents.createAsk",
  "agents.listAsks",
  "agents.getAsk",
  "agents.getAskFile",
  "agents.editAsk",
  "agents.deleteAsk",
  "agents.previewUrl",
  "agents.browser",
  "agents.computer",
  "agents.handoff",
  "agents.runCommand",
  "agents.listScheduledMessages",
  "agents.cancelScheduledMessage",
  "agentConnections.list",
  "apiTokenInbox.send",
  "apiTokenInbox.list",
  "pager.raise",
  // A WhatsApp reply speaks as the row's agent, to a contact (slice 2b).
  "messaging.reply",
  // So does a change of a message the agent posted (task bf6e1771).
  "messaging.edit",
  "messaging.delete",
  // A chat's messages are the row's agent's to read (task 682fd65a).
  "messaging.read",
  "messaging.routes",
  "messaging.log",
  // The manager's own room lists (task dfe5e1a0): an app serves strangers.
  "view.getOwn",
  // No app shape in the record: it would name the member.
  "agents.sendMessage",
  "agents.editMessage",
  "agents.respondInteraction",
  "agents.sendNow",
  "agents.call",
  "agents.callReport",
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
  "cron.create",
  "cron.runNow",
  "cron.runMessage",
  "cron.editRunMessage",
  // The stop note would name a member.
  "agents.abort",
  // App code does not read the agent reference.
  "agentReference.list",
  "agentReference.get",
  // A browser session's routes, which `authenticated` keeps from every app.
  "sessions.logout",
  "validate.env",
  // Chat attachments: `authenticated` keeps every app out, as the legacy wall
  // did (opening a route class to apps is its own decision).
  "chatFiles.upload",
  "chatFiles.get",
  "chatFiles.getImage",
  // App code serves strangers: it neither locks the office nor starts an
  // export of it (task cdd7883d), nor restarts it (task d3d229a8).
  "office.lockdown",
  "office.restart",
  "office.checkForRelease",
  "office.startExport",
  "office.exportStatus",
  // Nor does it read or cancel a move of the office (task 78733adf).
  "office.getMove",
  "office.cancelMove",
  "office.getMoveIn",
  "office.rerunMoveInPreflight",
  "office.copyMoveInLive",
  "office.retryMoveIn",
  "office.cancelMoveIn",
  // The member's browsers and computers (task 1901f7af): `authenticated`
  // keeps every app out; nobody asked for app code to pair a member's device.
  "browser.download",
  "browser.get",
  "browser.pair",
  "browser.revoke",
  "browser.revokeOne",
  "browser.reload",
  "computer.download",
  "computer.downloadMac",
  "computer.get",
  "computer.pair",
  "computer.revokeOne",
];

// An ORDINARY agent may also clear its own conversation, and take back its own
// queued messages (task e17989e0); an app has no conversation and sends under
// no agent id of its own.
// An app does not get its ordinary owner's agent:spawn either (task eb98cff1):
// app code serves strangers. A privileged owner's app keeps agent:manage.
const APP_REFUSED_SELF_ONLY_OPIDS = [
  "agents.newConversation",
  "agents.cancelQueued",
  "agents.spawn",
  // Nor its model listing, which agent:spawn opens (task e340753f).
  "backends.listModels",
];

describe("route table: an APP has its live owner agent's reach", () => {
  const generousDeps: GuardDeps = {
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
  // :id is the owner agent itself, so every self-bound route is open to the
  // agent and the walk shows what the app does NOT get.
  const params = {
    id: "a-owner",
    name: "hello",
    username: "alice",
    roomId: "r1",
    sessionPrefix: "abc",
    cronjobId: "j1",
    runId: "run-1",
    taskId: "t1",
    scheduledId: "s1",
    askId: "k1",
    interactionId: "i1",
    logEntryId: "l1",
    messageId: "m1",
    tokenId: "tok1",
  };
  const body = { senderAgentId: "a-owner", roomId: "r1", role: "member" };
  const store = {
    lookup: () => ({ appName: "hello", userId: "u-owner" }),
  } as unknown as AppTokenStore;
  const owned = () => ({ userId: "u-owner", createdByAgentId: "a-owner" });
  const ownerAgent =
    (priv: boolean, userId: string | null = "u-owner"): AppOwnerAgentResolver =>
    (agentId) =>
      agentId === "a-owner"
        ? { agentId, userId, access: priv ? "privileged" : "standard" }
        : null;
  const appWith = (resolveAgent: AppOwnerAgentResolver): Identity =>
    appIdentityFromToken("raw", store, owned, resolveAgent)!;
  const agent = (privileged: boolean): Identity => ({
    scope: "agent",
    userId: "u-owner",
    agentId: "a-owner",
    role: "member",
    capabilities: agentCapabilities(privileged),
  });
  const reach = (identity: Identity): Set<string> =>
    new Set(
      API_ROUTES.filter(
        (r) =>
          r.auth.kind !== "public" &&
          runAuthorize(r.auth, identity, params, body, generousDeps).ok,
      ).map((r) => r.opId),
    );

  for (const privileged of [false, true]) {
    const label = privileged ? "a privileged" : "an ordinary";
    it(`equals ${label} owner agent's reach, minus the refused routes, plus the app-self routes`, () => {
      const app = appWith(ownerAgent(privileged));
      // The enabling condition: the resolver found the owner.
      expect(app.ownerAgentId).toBe("a-owner");
      const appReach = reach(app);
      const agentReach = reach(agent(privileged));
      const onlyAgent = [...agentReach].filter((op) => !appReach.has(op));
      const onlyApp = [...appReach].filter((op) => !agentReach.has(op));
      const refused = [
        ...APP_REFUSED_OPIDS,
        ...(privileged ? [] : APP_REFUSED_SELF_ONLY_OPIDS),
      ];
      expect(onlyAgent.sort()).toEqual(
        refused.filter((op) => agentReach.has(op)).sort(),
      );
      expect(onlyApp.sort()).toEqual([...APP_REACHABLE_OPIDS].sort());
    });
  }

  it("names no refused route that the privileged owner agent cannot reach", () => {
    const agentReach = reach(agent(true));
    expect(APP_REFUSED_OPIDS.filter((op) => !agentReach.has(op))).toEqual([]);
  });

  it("falls back to the app-self routes when the owner is gone, has another manager, or the app has no manager", () => {
    for (const resolveAgent of [
      (() => null) as AppOwnerAgentResolver,
      ownerAgent(true, "u-other"),
    ]) {
      const app = appWith(resolveAgent);
      expect(app.ownerAgentId).toBeUndefined();
      expect([...reach(app)].sort()).toEqual([...APP_REACHABLE_OPIDS].sort());
    }
    // An app built by an agent with no manager: both user ids are null, and
    // two nulls are not the same manager.
    const orphan = appIdentityFromToken(
      "raw",
      store,
      () => ({ userId: null, createdByAgentId: "a-owner" }),
      ownerAgent(true, null),
    )!;
    expect(orphan.ownerAgentId).toBeUndefined();
    expect(orphan.capabilities).toEqual(appCapabilities(null));
  });

  // For every owner set, the property in rules/capability.cedar (slice 23).
  it("never holds secret:show", () => {
    expect(appWith(ownerAgent(true)).capabilities).not.toContain("secret:show");
  });

  // Task 1901f7af: `authenticated` already refuses an app on the device
  // routes; the set keeps it out as well, so a later guard change does not
  // hand a member's devices to app code.
  it("never holds device:manage, though its owner agent does", () => {
    expect(agentCapabilities(false)).toContain("device:manage");
    expect(appWith(ownerAgent(false)).capabilities).not.toContain(
      "device:manage",
    );
  });
});
