// Phase 2.3 - Route table contract tests (TDD red→green for NEW code).
//
// Structural invariants over the typed route table (the skeleton that REPLACES
// the dispatchCommand switch in Phase 3): unique opIds + method/path, every
// `emits` resolves to a registry event, every capability route has a valid
// capability + guard id, and a `public` route carries neither. Who reaches which
// route is in the other routes-table-*.test.ts files.
//
// T0: the table is data exercised directly, with no LLM. One test boots the
// harness server: the dispatcher answers a row only when it has a registered
// handler, so a dropped handler is a silent 404 that no table walk can see.

import { describe, it, expect, spyOn } from "bun:test";
import { startTestServer } from "./harness.ts";
import {
  API_ROUTES,
  PUBLIC_ROUTES,
  ALL_ROUTES,
  type RouteAuth,
  type RoutePrecondition,
} from "../routes/table.ts";
import { isEventId, type EventId } from "../events/registry.ts";
import { GUARD_FACTS } from "../policy/route-guard.ts";
import type { Capability } from "../identity/index.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

const ALL_CAPS = new Set<Capability>([
  ...userCapabilities(),
  ...agentCapabilities(false),
  ...agentCapabilities(true),
  ...runCapabilities(),
  // app:message, app:ask and pager:raise today; listed so a capability added to the APP
  // set has to be a real Capability, and so this union does not quietly go
  // stale.
  ...appCapabilities(null),
  ...apiCapabilities(),
]);

function capsOf(auth: RouteAuth): readonly Capability[] {
  if (auth.kind !== "capability") return [];
  return typeof auth.requiredCapability === "string"
    ? [auth.requiredCapability]
    : auth.requiredCapability;
}

describe("route table: identity invariants", () => {
  it("opIds are unique across the whole table", () => {
    const ids = ALL_ROUTES.map((r) => r.opId);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("(method, path) pairs are unique across the whole table", () => {
    const keys = ALL_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("route table: emits resolve to the event registry", () => {
  it("every emitted id is a real registry event", () => {
    for (const r of ALL_ROUTES) {
      for (const id of r.emits) {
        expect(isEventId(id)).toBe(true);
      }
    }
  });
});

describe("route table: capability routes are well-formed", () => {
  it("every capability route has a valid capability (any-of allowed) + a guard", () => {
    for (const r of API_ROUTES) {
      if (r.auth.kind !== "capability") continue;
      const caps = capsOf(r.auth);
      expect(caps.length).toBeGreaterThan(0);
      for (const c of caps) expect(ALL_CAPS.has(c)).toBe(true);
      expect(Object.hasOwn(GUARD_FACTS, r.auth.guard)).toBe(true);
    }
  });
  it("authenticated routes carry a guard but no capability (e.g. sessions.logout)", () => {
    const authnRoutes = API_ROUTES.filter(
      (r) => r.auth.kind === "authenticated",
    );
    expect(authnRoutes.length).toBeGreaterThan(0);
    for (const r of authnRoutes) {
      // kind "authenticated" → no requiredCapability field, has a guard.
      expect("requiredCapability" in r.auth).toBe(false);
      if (r.auth.kind !== "authenticated") throw new Error(r.opId);
      expect(Object.hasOwn(GUARD_FACTS, r.auth.guard)).toBe(true);
    }
  });
});

describe("route table: public routes carry no guard", () => {
  it("every API route is authenticated/capability - none public", () => {
    for (const r of API_ROUTES) {
      expect(r.auth.kind).not.toBe("public");
    }
  });
  it("every public route carries NO capability and NO guard", () => {
    expect(PUBLIC_ROUTES.length).toBeGreaterThan(0);
    for (const r of PUBLIC_ROUTES) {
      expect(r.auth.kind).toBe("public");
      expect("requiredCapability" in r.auth).toBe(false);
      expect("guard" in r.auth).toBe(false);
    }
  });
});

// The spec's per-route capability + emits, restated INDEPENDENTLY (like
// event-registry's SPEC_AUDIENCES). The table must match this exactly - a
// wrong-but-VALID emit or capability (a regression neither isEventId nor
// ALL_CAPS can catch) fails here. `caps: []` marks an `authenticated`-kind
// route (identity required, no capability).
const SPEC_ROUTE_CONTRACT: Record<
  string,
  { caps: Capability[]; emits: EventId[] }
> = {
  "agentReference.list": { caps: [], emits: [] },
  "agentReference.get": { caps: [], emits: [] },
  // GET /agents, the office directory.
  "agents.discovery": { caps: [], emits: [] },
  // An agent's face as an image: the directory's readers, per agent room.
  "agents.avatar": { caps: [], emits: [] },
  // Agents - lifecycle
  // Any-of: an operator or member through agent:manage, every agent through
  // agent:spawn (task eb98cff1; kill only of an agent it spawned).
  "agents.spawn": {
    caps: ["agent:manage", "agent:spawn"],
    emits: ["agent_added"],
  },
  "agents.kill": {
    caps: ["agent:manage", "agent:spawn"],
    emits: ["agent_removed", "killed_agent_added"],
  },
  "agents.revive": {
    caps: ["agent:manage"],
    emits: ["agent_added", "killed_agent_removed"],
  },
  // Any-of: an operator stops agents it can reach, and every agent stops any
  // agent it may message (task f4452169).
  "agents.abort": {
    caps: ["agent:manage", "agent:send-as-self"],
    emits: [],
  },
  "agents.update": { caps: ["agent:manage"], emits: ["agent_updated"] },
  // caps: [] = `authenticated`-kind (task 68891fa1): every agent may READ the
  // blob + version; only the WRITE (agents.update) is capability-gated.
  "agents.readInstructions": { caps: [], emits: [] },
  // The write pair of readInstructions: agents.update's capability and event.
  "agents.setInstructions": {
    caps: ["agent:manage"],
    emits: ["agent_updated"],
  },
  "agents.readSystemPrompt": { caps: [], emits: [] },
  // Same envelope as readSystemPrompt, computed from unsaved form fields;
  // the room guard on the body is the access check, nothing is written.
  "agents.previewSystemPrompt": { caps: [], emits: [] },
  "agents.setPrivileged": {
    caps: ["agent:privilege"],
    emits: ["agent_updated"],
  },
  // The access slider (task e77304b1): the same double gate.
  "agents.setAccess": {
    caps: ["agent:privilege"],
    emits: ["agent_updated"],
  },
  // A transfer clears the chat and moves the apps, schedules and webhooks
  // the agent made (task 6a9deaba).
  "agents.setManager": {
    caps: ["agent:manage"],
    emits: [
      "agent_updated",
      "clear_logs",
      "app_upserted",
      "cronjob_updated",
      "webhook_upserted",
    ],
  },
  "agents.move": { caps: ["agent:manage"], emits: ["agent_updated"] },
  "agents.setTopic": { caps: ["agent:manage"], emits: ["agent_updated"] },
  "agents.regenerateTopic": {
    caps: ["agent:manage"],
    emits: ["agent_updated"],
  },
  "rooms.swapDesks": { caps: ["agent:manage"], emits: ["agent_updated"] },
  // Agents - conversation
  "agents.sendMessage": {
    caps: [
      "agent:converse",
      "agent:send-as-self",
      "agent:send-as-cron",
      "api:send-message",
    ],
    // A member's own send moves their Recent list (task 5dac6b9b).
    emits: [
      "log_entry",
      "interaction_added",
      "agent_updated",
      "user_admin_updated",
      "user_self_updated",
    ],
  },
  "agents.respondInteraction": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["interaction_removed", "agent_updated", "log_entry", "clear_logs"],
  },
  "agents.editMessage": { caps: ["agent:converse"], emits: ["log_entry"] },
  // Task e17989e0: a USER or privileged agent cancels through converse, an
  // AGENT sender takes back its own item through send-as-self. Reading a queue
  // has the session list's capability and guard.
  "agents.cancelQueued": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.readQueue": { caps: ["log:read"], emits: [] },
  // Agents - scheduled messages (task 8ff369b5). Same any-of pair as
  // sendMessage: a USER manages via converse rights, an AGENT via
  // send-as-self; the scheduledMessagesOwner guard then scopes the AGENT
  // branch to its OWN outbox. No emits: pending entries have no UI surface
  // yet (post-fire they ride the normal queue events).
  "agents.listScheduledMessages": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.cancelScheduledMessage": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.sendNow": { caps: ["agent:converse"], emits: ["log_entry"] },
  // A voice call with the agent (task d49f6630): its handler takes a member's
  // own session only.
  "agents.call": {
    caps: ["agent:converse"],
    emits: ["log_entry", "agent_updated"],
  },
  "agents.callReport": { caps: ["agent:converse"], emits: [] },
  // newConversation: a USER or a PRIVILEGED agent clears via converse rights; an
  // ORDINARY agent clears ONLY itself via self:affordance. conversationReset
  // scopes the agent branch (privileged → room access; ordinary → self).
  "agents.newConversation": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["clear_logs"],
  },
  // handoff: same conversationReset split as newConversation (operator → room
  // access; ordinary agent → self). Resets (clear_logs) then delivers the brief
  // into the fresh session (log_entry).
  "agents.handoff": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["clear_logs", "log_entry"],
  },
  // runCommand: same conversationReset split (operator -> room access;
  // ordinary agent -> self). Runs a skill or an engine command (log_entry).
  "agents.runCommand": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["log_entry"],
  },
  "agents.resume": { caps: ["agent:converse"], emits: ["log_entry"] },
  "agents.listSessions": { caps: ["log:read"], emits: [] },
  "agents.terminal": { caps: ["log:read"], emits: [] },
  // Agents - self-affordances
  "agents.readFile": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.diff": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.editFile": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.terminalCommand": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.endCall": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.secretRequest": {
    caps: ["self:affordance"],
    emits: ["ask_upserted"],
  },
  "secretRequests.save": {
    caps: ["user:env"],
    emits: ["log_entry", "ask_removed", "discord_status", "telegram_status"],
  },
  "secretRequests.decline": {
    caps: ["user:env"],
    emits: ["log_entry", "ask_removed"],
  },
  "agents.sudoRequest": {
    caps: ["self:affordance"],
    emits: ["ask_upserted"],
  },
  // Browser sessions only: neither agents nor API tokens hold user:admin.
  "sudoRequests.run": {
    caps: ["user:admin"],
    emits: ["log_entry", "ask_removed"],
  },
  "sudoRequests.decline": {
    caps: ["user:admin"],
    emits: ["log_entry", "ask_removed"],
  },
  "agents.createAsk": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "agents.listAsks": { caps: ["self:affordance"], emits: [] },
  "agents.getAsk": { caps: ["self:affordance"], emits: [] },
  "agents.getAskFile": { caps: ["self:affordance"], emits: [] },
  "agents.askHistory": { caps: ["log:read"], emits: [] },
  "agents.askEvents": { caps: ["log:read"], emits: [] },
  // An ask change also reaches office owners as another member's ask
  // (task a49856f7); a secret request never does.
  "agents.editAsk": {
    caps: ["self:affordance"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "ask_removed",
      "others_ask_removed",
    ],
  },
  "agents.deleteAsk": {
    caps: ["self:affordance"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  "asks.list": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  // Other members' open asks, for an office owner (task a49856f7): the
  // handler refuses anyone else.
  "asks.listOthers": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  "asks.reply": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  "asks.dismiss": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // A paged ask's alarm stops; the ask stays open (task 74e8fc07).
  "asks.ack": {
    caps: ["agent:converse", "api:send-message"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The member picks the priority on the card (task a3c2da07).
  "asks.setPriority": {
    caps: ["agent:converse", "api:send-message"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The ask stays open (task 30915188).
  "asks.simplify": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask stays open (task fc2021b7).
  "asks.simplifyUndo": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask stays open (task 1466ea8b).
  "asks.rewrite": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask closes (task 1466ea8b).
  "asks.postpone": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The member runs the step's own route from the card (task e3d1bc63); the
  // run's change closes the ask.
  "asks.runAction": {
    caps: ["agent:converse"],
    emits: ["agent_updated", "ask_removed", "others_ask_removed", "log_entry"],
  },
  // The member runs one of the ask's commands (task c3b91695): terminal
  // panel users only. The run's end, and a close on success, come after the
  // 202.
  "asks.runCommand": {
    caps: ["terminal:use"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The member answers a computer prompt card (task 1557fc23): user:self in
  // user scope, a browser session only. The card closes later, on the
  // companion's promptClosed, through the store.
  "asks.computerAnswer": {
    caps: ["user:self"],
    emits: [],
  },
  // The member runs a refused command from its card (task 0faacc4e): the
  // ask Run's gate. The run's end comes as a log entry after the 202.
  "agents.runDeniedCommand": {
    caps: ["terminal:use"],
    emits: ["log_entry"],
  },
  // Any agent's ask by its id (task 03f5c534): the reach of its logs,
  // checked in the handler against the ask's agent.
  "asks.get": { caps: ["log:read"], emits: [] },
  // A file an open ask references where it is (task 37a660e8): read-only,
  // for the member who answers.
  "asks.getFile": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  "agents.previewUrl": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.browser": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.computer": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.contextUsage": { caps: ["log:read"], emits: [] },
  "agents.subscriptionUsage": { caps: ["log:read"], emits: [] },
  // Conversation-log search + retrieval. Its OWN capability, deliberately NOT
  // office:read (which plain agent tokens do not carry) and not self:affordance
  // (the scope reaches past the caller's own chat). Read-only, so no emits.
  "agents.logs": { caps: ["log:read"], emits: [] },
  // Agents - editor
  "agents.openFile": {
    caps: ["editor:use"],
    emits: ["editor_external_change"],
  },
  "agents.saveFile": { caps: ["editor:use"], emits: [] },
  "agents.closeFile": { caps: ["editor:use"], emits: [] },
  // Agents - uploads / files
  "agents.upload": { caps: ["file:upload"], emits: [] },
  "agents.getFile": { caps: ["office:read"], emits: [] },
  // The chat UI's attachment paths (/api/upload, /api/files, /api/images).
  "chatFiles.upload": { caps: [], emits: [] },
  "chatFiles.get": { caps: [], emits: [] },
  "chatFiles.getImage": { caps: [], emits: [] },
  "membersChat.page": { caps: ["chat:room"], emits: [] },
  "membersChat.post": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.pin": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.thumbsUp": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.edit": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.delete": {
    caps: ["chat:room"],
    emits: ["room_chat_deleted"],
  },
  "membersChat.markRead": {
    caps: ["chat:room"],
    emits: ["room_chat_read"],
  },
  "membersChat.upload": { caps: ["chat:room"], emits: [] },
  "membersChat.getFile": { caps: ["chat:room"], emits: [] },
  "roomChat.page": { caps: ["chat:room"], emits: [] },
  "roomChat.post": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.pin": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.thumbsUp": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.edit": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.delete": {
    caps: ["chat:room"],
    emits: ["room_chat_deleted"],
  },
  "roomChat.markRead": {
    caps: ["chat:room"],
    emits: ["room_chat_read"],
  },
  "roomChat.upload": { caps: ["chat:room"], emits: [] },
  "roomChat.getFile": { caps: ["chat:room"], emits: [] },
  // 1:1 chats between two members (task 019e4d7c): chat:members, which
  // people, API tokens and privileged agents hold; the pair check is in the
  // handler.
  "memberDms.list": { caps: ["chat:members"], emits: [] },
  "memberDms.page": { caps: ["chat:members"], emits: [] },
  "memberDms.post": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.thumbsUp": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.edit": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.delete": { caps: ["chat:members"], emits: ["dm_deleted"] },
  "memberDms.markRead": { caps: ["chat:members"], emits: ["dm_read"] },
  "memberDms.upload": { caps: ["chat:members"], emits: [] },
  "memberDms.getFile": { caps: ["chat:members"], emits: [] },
  // Floors: the lobby elevator's links to other offices
  "floors.list": { caps: ["office:read"], emits: [] },
  "floors.add": { caps: ["room:manage"], emits: ["floors_updated"] },
  "floors.name": { caps: ["room:manage"], emits: [] },
  "floors.remove": { caps: ["room:manage"], emits: ["floors_updated"] },
  // Rooms
  "rooms.create": { caps: ["room:manage"], emits: ["room_created"] },
  "rooms.close": {
    caps: ["room:manage"],
    emits: ["room_closed", "user_updated", "users_list"],
  },
  "rooms.rename": {
    caps: ["room:manage"],
    emits: [
      "room_renamed",
      "room_pet_updated",
      "room_skin_updated",
      "room_decor_updated",
      "room_cwd_updated",
    ],
  },
  "rooms.getSettings": { caps: ["room:manage"], emits: [] },
  // A room's GitHub issue link (task 7fc83592): an office owner's reach.
  "githubSync.get": { caps: ["task:read"], emits: [] },
  "githubSync.set": { caps: ["task:write"], emits: [] },
  "githubSync.delete": { caps: ["task:write"], emits: [] },
  "rooms.readInstructions": { caps: ["room:manage"], emits: [] },
  "rooms.setInstructions": {
    caps: ["room:manage"],
    emits: ["room_settings_updated"],
  },
  // View preferences
  "view.setOrder": { caps: ["view:manage"], emits: ["full_state"] },
  "view.setShown": {
    caps: ["view:manage"],
    emits: ["full_state", "user_updated"],
  },
  "view.setNotifRooms": { caps: ["view:manage"], emits: ["user_updated"] },
  "view.setTucked": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.setPushRooms": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.setPinned": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // The Inbox seen marks (task 64d3950a): a record field, user:self as
  // prefs.update.
  "view.markInboxSeen": {
    caps: ["user:self"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.listRooms": { caps: ["view:manage"], emits: [] },
  // An agent's read of its manager's room lists (task dfe5e1a0).
  "view.getOwn": { caps: ["self:affordance"], emits: [] },
  // The member's own browsers and computers (task 1901f7af): the member, or
  // their agent acting for them (device:manage); no API token, run or app.
  "browser.download": { caps: ["device:manage"], emits: [] },
  "browser.get": { caps: ["device:manage"], emits: [] },
  "browser.pair": { caps: ["device:manage"], emits: [] },
  "browser.revoke": { caps: ["device:manage"], emits: [] },
  "browser.revokeOne": { caps: ["device:manage"], emits: [] },
  "browser.reload": { caps: ["device:manage"], emits: [] },
  // The Apply of a browser-access ask (task 09e2ea81): user:self in user
  // scope, a member's browser session only.
  "browser.setAccess": { caps: ["user:self"], emits: [] },
  "computer.download": { caps: ["device:manage"], emits: [] },
  "computer.downloadMac": { caps: ["device:manage"], emits: [] },
  "computer.get": { caps: ["device:manage"], emits: [] },
  "computer.pair": { caps: ["device:manage"], emits: [] },
  "computer.revokeOne": { caps: ["device:manage"], emits: [] },
  // Personal preferences (task 49d4e2f6). user:self, NOT view:manage - these
  // are record fields, and user:self is the capability that already means
  // "edit a user record" while staying out of both agent capability sets.
  "prefs.update": {
    caps: ["user:self"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // The member's own WhatsApp link (task d03a61d8): never an agent, an API
  // token or an owner acting for them. The status can carry the linking QR.
  "whatsapp.status": { caps: ["user:self"], emits: [] },
  "whatsapp.link": { caps: ["user:self"], emits: ["whatsapp_status"] },
  "whatsapp.unlink": { caps: ["user:self"], emits: ["whatsapp_status"] },
  // The member's own contact rows and the chats their WhatsApp saw (slice 2).
  "whatsapp.chats": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.list": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.create": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.update": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.delete": { caps: ["user:self"], emits: [] },
  // The member's own Telegram bot and routes, as Discord's: the member or
  // their privileged agent; only the member connects with a raw token.
  "telegram.status": { caps: ["integration:manage"], emits: [] },
  "telegram.connect": { caps: ["user:self"], emits: ["telegram_status"] },
  "telegram.disconnect": {
    caps: ["integration:manage"],
    emits: ["telegram_status"],
  },
  "telegram.chats": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.list": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.create": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.update": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.delete": { caps: ["integration:manage"], emits: [] },
  // The member's own Gmail and its routes, as Telegram's. The sign-in is the
  // member's own.
  "gmail.status": { caps: ["integration:manage"], emits: [] },
  "gmail.setup": { caps: ["user:self"], emits: [] },
  "gmail.signIn": { caps: ["user:self"], emits: [] },
  "gmail.callback": { caps: ["user:self"], emits: ["gmail_status"] },
  "gmail.finish": { caps: ["user:self"], emits: ["gmail_status"] },
  "gmail.disconnect": {
    caps: ["integration:manage"],
    emits: ["gmail_status"],
  },
  "gmail.labels": { caps: ["integration:manage"], emits: [] },
  "gmailRoutes.list": { caps: ["integration:manage"], emits: [] },
  "gmailRoutes.create": { caps: ["integration:manage"], emits: [] },
  "gmailRoutes.update": { caps: ["integration:manage"], emits: [] },
  "gmailRoutes.delete": { caps: ["integration:manage"], emits: [] },
  // The member's own Discord bots and routes (task 7fd44c30): never an
  // agent, an API token or an owner acting for them. A connect or a
  // disconnect changes the bots the member's card shows.
  "discord.list": { caps: ["integration:manage"], emits: [] },
  "discord.connect": { caps: ["user:self"], emits: ["discord_status"] },
  "discord.disconnect": {
    caps: ["integration:manage"],
    emits: ["discord_status"],
  },
  "discord.guilds": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.list": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.create": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.update": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.delete": { caps: ["integration:manage"], emits: [] },
  // A reply draft (slice 2b): the row's own agent only, as an ask to the
  // row's member. The handler refuses every other agent with 404.
  "messaging.reply": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // A change of the agent's own message (task bf6e1771): as a reply, at once
  // or as an ask. The handler refuses every other agent with 404.
  "messaging.edit": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "messaging.delete": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // An email to an agent that the member listed (task 1afcdfba): it starts a
  // turn there. The handler refuses every other agent with 404.
  "messaging.passOn": {
    caps: ["self:affordance"],
    emits: ["log_entry", "agent_updated"],
  },
  // The row's own agent reads its chat (task 682fd65a); the handler refuses
  // every other agent with 404.
  "messaging.read": { caps: ["self:affordance"], emits: [] },
  // The agent's own routes (task 682fd65a).
  "messaging.routes": { caps: ["self:affordance"], emits: [] },
  // What happened to each message (task eea114cc): a member's own rows, by
  // their session only, and what an agent may see of them.
  "messages.log": { caps: ["user:self"], emits: [] },
  "messages.sources": { caps: ["user:self"], emits: [] },
  "messaging.log": { caps: ["self:affordance"], emits: [] },
  // Voice input spends the caller's user's OPENAI_API_KEY; it changes no state.
  "voice.status": { caps: ["voice:use"], emits: [] },
  "voice.transcribe": { caps: ["voice:use"], emits: [] },
  "voice.speak": { caps: ["voice:use"], emits: [] },
  // A member's voice choice, set by the member or an owner (task 7a3b4114).
  "memberVoice.get": { caps: ["integration:manage"], emits: [] },
  // A member's recording mode words, read by the member or an owner for the
  // OCR check of a demo video (task 6e08239a).
  "memberRecordingWords.get": { caps: ["integration:manage"], emits: [] },
  "memberVoice.update": {
    caps: ["integration:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // The office's voice default, by an owner (task d1333d7b).
  "officeVoice.get": { caps: ["integration:manage"], emits: [] },
  "officeVoice.update": { caps: ["integration:manage"], emits: [] },
  "userEnv.get": { caps: ["user:env"], emits: [] },
  "userEnv.replace": { caps: ["user:env"], emits: [] },
  "userEnv.names": { caps: ["integration:manage"], emits: [] },
  "userEnv.set": { caps: ["integration:manage"], emits: [] },
  "userEnv.remove": { caps: ["integration:manage"], emits: [] },
  "officeEnv.names": { caps: ["integration:manage"], emits: [] },
  "officeEnv.get": { caps: ["user:env"], emits: [] },
  "officeEnv.replace": { caps: ["user:env"], emits: [] },
  "officeEnv.set": { caps: ["integration:manage"], emits: [] },
  "officeEnv.remove": { caps: ["integration:manage"], emits: [] },
  "secrets.list": { caps: ["integration:manage"], emits: [] },
  "secrets.create": { caps: ["integration:manage"], emits: [] },
  "secrets.rotate": { caps: ["integration:manage"], emits: [] },
  "secrets.update": { caps: ["integration:manage"], emits: [] },
  "secrets.delete": { caps: ["integration:manage"], emits: [] },
  "secrets.test": { caps: ["integration:manage"], emits: [] },
  "secrets.reissue": { caps: ["integration:manage"], emits: [] },
  "secrets.reveal": { caps: ["secret:show"], emits: [] },
  "officeSecrets.list": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.create": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.rotate": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.update": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.delete": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.test": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.reissue": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.reveal": { caps: ["secret:show"], emits: [] },
  "mcpServers.list": { caps: ["integration:manage"], emits: [] },
  "mcpServers.create": { caps: ["integration:manage"], emits: [] },
  "mcpServers.update": { caps: ["integration:manage"], emits: [] },
  "mcpServers.delete": { caps: ["integration:manage"], emits: [] },
  "mcpServers.test": { caps: ["integration:manage"], emits: [] },
  "mcpServers.signIn": { caps: ["user:env"], emits: [] },
  "mcpOAuth.callback": { caps: ["user:env"], emits: [] },
  "officeMcpServers.list": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.create": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.update": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.delete": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.test": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.signIn": { caps: ["user:env"], emits: [] },
  "pagerSettings.get": { caps: ["integration:manage"], emits: [] },
  // A paged ask's send records are on no wire (task 74e8fc07).
  "pagerSettings.update": { caps: ["integration:manage"], emits: [] },
  "pagerSettings.test": { caps: ["integration:manage"], emits: [] },
  // The member's own "changed for you" list: a human or their own token.
  "integrationChanges.list": { caps: ["user:env"], emits: [] },
  "copySetup.get": { caps: ["integration:manage"], emits: [] },
  "copySetup.skip": { caps: ["integration:manage"], emits: [] },
  "pushDevices.list": { caps: ["user:env"], emits: [] },
  "pushDevices.add": { caps: ["user:env"], emits: [] },
  "pushDevices.remove": { caps: ["user:env"], emits: [] },
  "pushDevices.test": { caps: ["user:env"], emits: [] },
  "apiTokens.list": { caps: ["user:self"], emits: [] },
  "pushPhones.add": { caps: ["user:self"], emits: [] },
  "apiTokens.mint": { caps: ["user:self"], emits: [] },
  "apiTokens.revoke": { caps: ["user:self"], emits: [] },
  "apiTokens.adminList": { caps: ["user:admin"], emits: [] },
  "apiTokens.adminRevoke": { caps: ["user:admin"], emits: [] },
  "providerAccounts.list": { caps: ["user:self"], emits: [] },
  "openCode.status": { caps: ["user:self"], emits: [] },
  "connections.list": { caps: ["user:self"], emits: [] },
  "agentConnections.list": { caps: [], emits: [] },
  "memberConnections.list": { caps: ["integration:manage"], emits: [] },
  // A member's own sign-ins, for an owner (task f183fac3): the manager
  // pushes to the member, as for the /api/me routes.
  "memberProviderAccounts.list": { caps: ["integration:manage"], emits: [] },
  // The account usage card (task 3e70b6d4), for every member's session: the
  // office's accounts and their own (task faf036ad).
  "accountUsage.list": { caps: ["user:self"], emits: [] },
  "accountUsage.read": { caps: ["user:self"], emits: [] },
  "memberProviderAccounts.refresh": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.start": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.callback": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.cancel": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.disconnect": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.setApiKey": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.removeApiKey": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.setCloud": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.removeCloud": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.start": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.callback": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.refresh": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.cancel": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.disconnect": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.setApiKey": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.removeApiKey": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.setCloud": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.removeCloud": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "apiTokenInbox.send": {
    caps: ["agent:send-to-api-token"],
    emits: ["log_entry"],
  },
  "apiTokenInbox.list": { caps: ["agent:send-to-api-token"], emits: [] },
  "apiTokenInbox.drain": { caps: ["api:drain-inbox"], emits: [] },
  // Users
  "users.create": {
    caps: ["user:admin", "user:create"],
    emits: ["users_list"],
  },
  // Authenticated: who reads is the room-overlap guard (memberSharesRoom).
  // The profile has the instructions' reach (task b94dfd25 4b).
  "users.read": { caps: [], emits: [] },
  // A member's own OS user for the owner's page (task b94dfd25 4c-i): read
  // only, an office owner's reach (memberOsUserOwner).
  "users.osUser.get": { caps: ["office:read"], emits: [] },
  // The owner's Run (4c-iii): the sudo password goes to root, so only
  // a browser session with user:admin.
  "users.osUser.run": { caps: ["user:admin"], emits: [] },
  "users.readInstructions": { caps: [], emits: [] },
  // Writes only the text, so no role change and no full_state.
  "users.setInstructions": {
    caps: ["user:self", "user:admin", "user:prompt"],
    emits: ["user_updated", "users_list"],
  },
  // Any member's sidebar Pinned list (task 35596be5): an owner's reach, whose
  // guard (memberPinsOwner) refuses everyone else. The PUT sends the target's
  // private record, as view.setPinned does.
  "users.readPinned": { caps: ["user:pins"], emits: [] },
  "users.setPinned": {
    caps: ["user:pins"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // A privileged agent renames a member (user:rename, name only); no API
  // token edits a member record. Instructions are users.setInstructions.
  "users.update": {
    caps: ["user:self", "user:admin", "user:rename"],
    emits: [
      "user_updated",
      "users_list",
      "user_admin_updated",
      "user_self_updated",
      "full_state",
      "invites_list",
    ],
  },
  "users.setAccess": {
    caps: ["user:admin"],
    emits: ["user_admin_updated", "user_self_updated", "full_state"],
  },
  "users.delete": {
    caps: ["user:self", "user:admin"],
    emits: ["users_list", "session_expired", "invites_list"],
  },
  // Removed members (task 321e7b8e): owner only, cookie USER only.
  "users.removedList": { caps: ["user:admin"], emits: [] },
  "users.restore": {
    caps: ["user:admin"],
    emits: ["users_list", "removed_members"],
  },
  "users.purge": { caps: ["user:admin"], emits: ["removed_members"] },
  // Sessions, invites, access
  "invites.mint": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.mintSelf": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.mintRecovery": {
    caps: ["invite:manage"],
    emits: ["invites_list"],
  },
  "invites.list": { caps: ["invite:manage"], emits: [] },
  // Member sign-in email and the office's mail account (task 3be8a01f):
  // invite:manage, so no agent, app or API token reaches them.
  "memberEmail.get": { caps: ["invite:manage"], emits: [] },
  "memberEmail.set": { caps: ["invite:manage"], emits: ["invites_list"] },
  "memberEmail.remove": { caps: ["invite:manage"], emits: ["invites_list"] },
  "memberEmail.sendSignInLink": {
    caps: ["invite:manage"],
    emits: ["invites_list"],
  },
  "unknownEmailCards.get": { caps: ["invite:manage"], emits: [] },
  "mailSettings.get": { caps: ["invite:manage"], emits: [] },
  "mailSettings.set": { caps: ["invite:manage"], emits: [] },
  "mailSettings.remove": { caps: ["invite:manage"], emits: [] },
  "mailSettings.test": { caps: ["invite:manage"], emits: ["invites_list"] },
  "emailSignIn.get": { caps: ["invite:manage"], emits: [] },
  "emailSignIn.set": { caps: ["invite:manage"], emits: [] },
  // Company sign-in (task ab6183d8): invite:manage, so no agent, app or API
  // token points the office at another provider or connects an account.
  "companySignIn.get": { caps: ["invite:manage"], emits: [] },
  "companySignIn.paused": { caps: ["invite:manage"], emits: [] },
  "companySignIn.waiting": { caps: ["invite:manage"], emits: [] },
  "companySignIn.decideWaiting": {
    caps: ["invite:manage"],
    emits: ["users_list", "removed_members"],
  },
  "companySignIn.set": { caps: ["invite:manage"], emits: [] },
  "companySignIn.setAccess": { caps: ["invite:manage"], emits: [] },
  "companySignIn.setEnabled": { caps: ["invite:manage"], emits: [] },
  "companySignIn.setOnlyCompany": { caps: ["invite:manage"], emits: [] },
  "companySignIn.startEmpty": { caps: ["invite:manage"], emits: [] },
  "companySignIn.test": { caps: ["invite:manage"], emits: [] },
  "companyAccount.get": { caps: ["invite:manage"], emits: [] },
  "companyAccount.connect": { caps: ["invite:manage"], emits: [] },
  "companyAccount.confirm": { caps: ["invite:manage"], emits: [] },
  "companyAccount.remove": { caps: ["invite:manage"], emits: [] },
  "companyAccount.mark": { caps: ["invite:manage"], emits: [] },
  "companyAccount.unmark": { caps: ["invite:manage"], emits: [] },
  "invites.extend": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.revoke": {
    caps: ["invite:manage"],
    emits: ["invite_revoked", "invites_list"],
  },
  "sessions.list": { caps: ["session:manage"], emits: [] },
  "sessions.listForMember": { caps: [], emits: [] },
  "invites.listForMember": { caps: [], emits: [] },
  "sessions.revoke": {
    caps: ["session:manage"],
    emits: ["session_revoked", "sessions_active_list", "session_expired"],
  },
  "sessions.logout": { caps: [], emits: ["session_expired"] },
  "office.getAccess": { caps: ["office:admin"], emits: [] },
  "office.setAccess": { caps: ["office:admin"], emits: ["invites_list"] },
  // In-UI update trigger (release channel): owner-only, no emits - the
  // update_status event is fed by the checker, never by these routes.
  "office.updateInfo": { caps: ["office:admin"], emits: [] },
  "office.triggerUpdate": { caps: ["office:admin"], emits: [] },
  // A finished check goes to every tab (task 24605cc1).
  "office.checkForRelease": {
    caps: ["office:rescue"],
    emits: ["update_status"],
  },
  // The rescue kit inside the office (task cdd7883d): owners and their agents
  // lock and start an export; only an owner's session downloads it.
  "office.lockdown": { caps: ["office:rescue"], emits: [] },
  "office.restart": { caps: ["office:rescue"], emits: [] },
  "office.startExport": { caps: ["office:rescue"], emits: [] },
  "office.exportStatus": { caps: ["office:rescue"], emits: [] },
  "office.downloadExport": { caps: ["office:admin"], emits: [] },
  // Moving the office (task 78733adf): only an owner's session mints the move
  // code (it gives a full copy of the office); owners and their agents read
  // and cancel the move before the lock.
  "office.mintMoveCode": { caps: ["office:admin"], emits: [] },
  "office.getMove": { caps: ["office:rescue"], emits: [] },
  "office.cancelMove": { caps: ["office:rescue"], emits: [] },
  // The new office's side of a move (slice 2b): only an owner's session
  // starts it and sends the lock (both replace this office with another);
  // owners and their agents read it, run the preflight or the pull again,
  // and cancel it.
  "office.startMoveIn": { caps: ["office:admin"], emits: [] },
  "office.lockMoveIn": { caps: ["office:admin"], emits: [] },
  "office.finishMoveIn": { caps: ["office:admin"], emits: [] },
  "office.getMoveIn": { caps: ["office:rescue"], emits: [] },
  "office.rerunMoveInPreflight": { caps: ["office:rescue"], emits: [] },
  "office.copyMoveInLive": { caps: ["office:rescue"], emits: [] },
  "office.retryMoveIn": { caps: ["office:rescue"], emits: [] },
  "office.cancelMoveIn": { caps: ["office:rescue"], emits: [] },
  // Office settings, validation, backends
  "office.getSettings": { caps: ["office:settings"], emits: [] },
  "office.getMemberUsageStatus": { caps: ["office:settings"], emits: [] },
  "office.setSettings": {
    caps: ["office:settings"],
    emits: ["office_settings_updated"],
  },
  "office.readInstructions": { caps: ["office:settings"], emits: [] },
  "office.setInstructions": {
    caps: ["office:settings"],
    emits: ["office_settings_updated"],
  },
  "office.enterprise.get": { caps: ["office:settings"], emits: [] },
  "office.enterprise.setEnabled": { caps: ["office:settings"], emits: [] },
  "office.enterprise.setSecret": { caps: ["office:settings"], emits: [] },
  "office.enterprise.check": { caps: ["office:settings"], emits: [] },
  "validate.cwd": { caps: ["agent:manage"], emits: [] },
  "validate.env": { caps: ["office:read"], emits: [] },
  // Any-of, like agents.spawn: an agent picks a model for the agents it
  // spawns, inside its own folder (task e340753f).
  "backends.listModels": { caps: ["agent:manage", "agent:spawn"], emits: [] },
  // Tasks
  "audit.list": { caps: ["audit:read"], emits: [] },
  "terminalRecordings.list": { caps: ["audit:read"], emits: [] },
  "terminalRecordings.get": { caps: ["audit:read"], emits: [] },
  "tasks.history": { caps: ["task:read"], emits: [] },
  "tasks.restore": { caps: ["audit:read"], emits: ["tasks"] },
  "tasks.list": { caps: ["task:read"], emits: [] },
  "tasks.get": { caps: ["task:read"], emits: [] },
  "tasks.create": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.update": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.claim": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.done": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.delete": { caps: ["task:write"], emits: ["tasks"] },
  // Pager. pager:raise is held by AGENT and APP (source and target come from
  // the raising token); reads and ack/resolve follow the ask's rules in the
  // handler. A page is a paged ask (task 74e8fc07): each route emits what the
  // ask route it matches emits.
  "pager.raise": {
    caps: ["pager:raise"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.list": { caps: ["pager:read"], emits: [] },
  "pager.get": { caps: ["pager:read"], emits: [] },
  "pager.ack": {
    caps: ["pager:write"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.resolve": {
    caps: ["pager:write"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // GET /auth/app, the app sign-in mint for a member's browser session.
  "apps.mintSignIn": { caps: [], emits: [] },
  // Apps (agent-built web apps isomux runs). app:read / app:write are BASELINE
  // agent capabilities - an agent registering the app it just built IS the
  // feature - so the object-level scoping is carried by the
  // appOwnerOrOfficeOwner guard, not by capability absence. No emits until the
  // Apps tab exists.
  "apps.list": { caps: ["app:read"], emits: [] },
  "apps.widget": { caps: ["app:read"], emits: [] },
  "apps.manifest": { caps: ["app:read"], emits: [] },
  "apps.get": { caps: ["app:read"], emits: [] },
  "apps.getThumbnail": { caps: ["app:read"], emits: [] },
  "apps.setThumbnail": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.register": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.update": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.delete": { caps: ["app:write"], emits: ["app_deleted"] },
  "apps.logs": { caps: ["app:read"], emits: [] },
  // The recovery verbs are app:write, not app:read: they change what is
  // running on the box.
  "apps.start": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.stop": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.restart": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.reload": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.archive": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.unarchive": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.publish": { caps: ["user:admin"], emits: ["app_upserted"] },
  "apps.unpublish": { caps: ["app:write"], emits: ["app_upserted"] },
  // The app-SELF route. app:message is held by APP scope alone, so this is the
  // one line in this table whose capability no human and no agent carries.
  "apps.sendMessage": { caps: ["app:message"], emits: ["log_entry"] },
  // The app pager routes: an app raises and resolves its own pages.
  "pager.appRaise": {
    caps: ["pager:raise"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.appResolve": {
    caps: ["pager:raise"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // The app ask routes: an app opens and manages its own asks, in its target
  // agent's name. app:ask is held by APP scope alone, as app:message is.
  "asks.appCreate": {
    caps: ["app:ask"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "asks.appList": { caps: ["app:ask"], emits: [] },
  "asks.appGet": { caps: ["app:ask"], emits: [] },
  "asks.appEdit": {
    caps: ["app:ask"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "asks.appDelete": {
    caps: ["app:ask"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // Webhooks. The secret routes are webhook:write AND a human session.
  "webhooks.list": { caps: ["webhook:read"], emits: [] },
  "webhooks.get": { caps: ["webhook:read"], emits: [] },
  "webhooks.create": { caps: ["webhook:write"], emits: ["webhook_upserted"] },
  "webhooks.update": { caps: ["webhook:write"], emits: ["webhook_upserted"] },
  "webhooks.delete": { caps: ["webhook:write"], emits: ["webhook_deleted"] },
  "webhooks.deliveries": { caps: ["webhook:read"], emits: [] },
  "webhooks.dryRun": { caps: ["webhook:read"], emits: [] },
  "webhooks.readSecret": { caps: ["webhook:write"], emits: [] },
  "webhooks.rotateSecret": {
    caps: ["webhook:write"],
    emits: ["webhook_upserted"],
  },
  // Cronjobs
  "cron.list": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.get": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.readSystemPrompt": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.create": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_added"],
  },
  "cron.update": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_updated"],
  },
  "cron.delete": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_deleted"],
  },
  "cron.runNow": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_run_updated"],
  },
  "cron.readInstructions": { caps: ["cron:manage"], emits: [] },
  "cron.setInstructions": {
    caps: ["cron:manage"],
    emits: ["cronjobs_prompt_updated"],
  },
  "cron.listRuns": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.listAllRuns": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.getRun": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.runMessage": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cron_run_log_entry"],
  },
  "cron.editRunMessage": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cron_run_log_entry"],
  },
  "cron.runReadFile": {
    caps: ["self:affordance"],
    emits: ["cron_run_log_entry"],
  },
  "cron.runDiff": { caps: ["self:affordance"], emits: ["cron_run_log_entry"] },
  // System
  "system.backupStatus": { caps: ["office:read"], emits: [] },
  // Task e9776386: where the office's full archive goes is the owner's call.
  "system.setBackupSettings": { caps: ["office:admin"], emits: [] },
  "system.version": { caps: [], emits: [] },
  // Storage (task 2366ccb0). usage reads like backupStatus (office:read, agents
  // included - it is a size report); prune deletes, so office:admin + owner.
  "storage.usage": { caps: ["office:read"], emits: [] },
  "usage.read": { caps: ["office:read"], emits: [] },
  "storage.prune": { caps: ["office:admin"], emits: [] },
  "storage.compress": { caps: ["office:admin"], emits: [] },
  "storage.retention": { caps: ["office:read"], emits: [] },
  "storage.setRetention": { caps: ["office:admin"], emits: [] },
  // Memory (isomux-memory)
  "memory.read": { caps: ["memory:read"], emits: [] },
  "memory.append": { caps: ["memory:write"], emits: [] },
  "memory.replace": { caps: ["memory:write"], emits: [] },
  // Skill usage (per-user Skill-menu sort counts; task f1769b1a). office:read
  // keeps plain agent tokens out; counts are identity-keyed, so no resource
  // guard beyond authenticated.
  "skills.usageCounts": { caps: ["office:read"], emits: [] },
  // Skills page: read needs only an operational identity; save and create
  // take editor:use, the editor panel's save capability.
  "skills.catalog": { caps: [], emits: [] },
  "skills.readFile": { caps: [], emits: [] },
  "skills.saveFile": { caps: ["editor:use"], emits: ["slash_commands"] },
  "skills.deleteFile": { caps: ["editor:use"], emits: ["slash_commands"] },
  "skills.create": { caps: ["editor:use"], emits: ["slash_commands"] },
};

describe("route table: per-route capability + emits match the spec exactly", () => {
  it("covers exactly the API route opIds (no missing/extra)", () => {
    expect(new Set(API_ROUTES.map((r) => r.opId))).toEqual(
      new Set(Object.keys(SPEC_ROUTE_CONTRACT)),
    );
  });
  it("every route's required capabilities match the spec", () => {
    for (const r of API_ROUTES) {
      const spec = SPEC_ROUTE_CONTRACT[r.opId];
      if (!spec) throw new Error(`no spec for ${r.opId}`);
      expect(new Set(capsOf(r.auth))).toEqual(new Set(spec.caps));
    }
  });
  it("every route's emits match the spec (wrong-but-valid emit fails here)", () => {
    for (const r of API_ROUTES) {
      const spec = SPEC_ROUTE_CONTRACT[r.opId];
      if (!spec) throw new Error(`no spec for ${r.opId}`);
      expect(new Set(r.emits)).toEqual(new Set(spec.emits));
    }
  });
});

// The live-state semantic preconditions each route's Phase-3 handler must
// enforce (kept out of the pure route guard). Pinned as typed data so the
// audit surface is machine-readable and Phase 3 cannot silently drop a check.
// Routes not listed must carry NO preconditions.
const SPEC_PRECONDITIONS: Record<string, RoutePrecondition[]> = {
  "agents.revive": ["reviveLastRoomAccess"],
  "agents.sendMessage": [
    "messageRecipientExists",
    "messagePendingPermissionBindsParam",
    // The lock, except a member's answer to a running turn's permission prompt.
    "officeNotEnterpriseLockedOrPermissionAnswer",
  ],
  // The Enterprise Contract lock (task f1304a60): every route where a
  // caller's request puts text into an agent's conversation or starts an
  // agent turn. Webhooks, schedules firing and queued messages stay out.
  "agents.editMessage": ["officeNotEnterpriseLocked"],
  // Its words would all be refused, and the member pays for the call.
  "agents.call": ["officeNotEnterpriseLocked"],
  "agents.callReport": ["officeNotEnterpriseLocked"],
  "agents.handoff": ["officeNotEnterpriseLocked"],
  "agents.runCommand": ["officeNotEnterpriseLocked"],
  "apps.sendMessage": ["officeNotEnterpriseLocked"],
  "asks.reply": ["officeNotEnterpriseLocked"],
  "asks.dismiss": ["officeNotEnterpriseLocked"],
  "asks.simplify": ["officeNotEnterpriseLocked"],
  "asks.rewrite": ["officeNotEnterpriseLocked"],
  "asks.postpone": ["officeNotEnterpriseLocked"],
  "asks.setPriority": ["officeNotEnterpriseLocked"],
  "asks.simplifyUndo": ["officeNotEnterpriseLocked"],
  "asks.runCommand": ["officeNotEnterpriseLocked"],
  "agents.runDeniedCommand": ["officeNotEnterpriseLocked"],
  "cron.runNow": ["officeNotEnterpriseLocked"],
  "cron.runMessage": ["officeNotEnterpriseLocked"],
  "cron.editRunMessage": ["officeNotEnterpriseLocked"],
  "apiTokenInbox.send": ["apiTokenInboxTargetAvailable"],
  "invites.revoke": ["inviteOwnerOrSelf"],
  "sessions.revoke": ["sessionOwnerOrSelf"],
  "users.delete": ["userDeleteNotSelfOwner", "userDeleteNotLastOwner"],
  "validate.env": ["validateEnvBodySelfSubject"],
  "webhooks.create": ["webhookTargetAllowed"],
  "webhooks.update": ["webhookTargetAllowed"],
};

describe("route table: typed preconditions are pinned (Phase 3 can't forget)", () => {
  it("exactly the documented routes carry preconditions", () => {
    const withPre = API_ROUTES.filter(
      (r) => (r.preconditions?.length ?? 0) > 0,
    ).map((r) => r.opId);
    expect(new Set(withPre)).toEqual(new Set(Object.keys(SPEC_PRECONDITIONS)));
  });
  it("each route's preconditions match the spec exactly", () => {
    for (const r of API_ROUTES) {
      const expected = SPEC_PRECONDITIONS[r.opId] ?? [];
      expect(new Set(r.preconditions ?? [])).toEqual(new Set(expected));
    }
  });
});

// Task d0d38eb9: GET /agents and GET /auth/app are table routes outside /api.
// The dispatcher matches the table on every path, so a row outside /api
// answers before the static UI: a new one would shadow a page silently.
describe("route table: rows outside /api", () => {
  it("are exactly the office directory and the app sign-in mint", () => {
    expect(
      API_ROUTES.filter((r) => !r.path.startsWith("/api/"))
        .map((r) => `${r.method} ${r.path}`)
        .sort(),
    ).toEqual(["GET /agents", "GET /auth/app"]);
  });
});

// The dispatcher takes an API_ROUTES match only when the row has a registered
// handler (server/isomux-office.ts); a row without one falls through, before
// the auth wall, to the /api 404 or the static serve. So a request with no
// identity answers 401 on every row that has a handler, and anything else
// names a row whose handler is missing.
describe("route table: every API route has a handler", () => {
  it("answers 401 unauthenticated to a request with no identity on every row", async () => {
    const srv = await startTestServer();
    try {
      await srv.seedOwner("Morgan");
      // The auth wall logs each cookie-less browser path once.
      const log = spyOn(console, "log").mockImplementation(() => {});
      const missing: string[] = [];
      try {
        for (const route of API_ROUTES) {
          const res = await srv.http(route.path.replace(/:\w+/g, "x"), {
            method: route.method,
          });
          const text = await res.text();
          let code: string | undefined;
          try {
            code = (JSON.parse(text) as { error?: { code?: string } }).error
              ?.code;
          } catch {
            code = undefined;
          }
          if (res.status !== 401 || code !== "unauthenticated")
            missing.push(`${route.opId} -> ${res.status} ${code ?? "no code"}`);
        }
      } finally {
        log.mockRestore();
      }
      expect(missing).toEqual([]);
    } finally {
      await srv.stop();
    }
  });
});
