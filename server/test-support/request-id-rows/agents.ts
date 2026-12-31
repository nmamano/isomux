// The rows of the agents' routes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appRegistrationGeneration, appRegistry } from "../../app-registry.ts";
import { HOLD, as, fresh, must } from "../request-id-world.ts";
import {
  type Answer,
  type Build,
  file,
  type Own,
  type RequestRow,
  text,
  upload,
  type Variant,
  VERSION,
} from "./row.ts";

// An ask of the member who manages the agent, with a step.
const stepAsk = (step: (b: Build) => unknown): Variant => ({
  build: async (b) => ({ ...text, step: await step(b) }),
});

// A file in the agents' work folder.
const walkFile = (b: Build): string => {
  writeFileSync(join(b.w.srv.workDir, "walk.txt"), "walk");
  return "walk.txt";
};
const IGNORED_SENDER: Answer = {
  status: 200,
  why: "ignored: the session is the sender",
  callers: ["session"],
};
const NO_SENDER: Answer = {
  status: 400,
  why: "refused: the token is the sender",
  callers: ["api token", "schedule run"],
};
const NO_SUCH_FILE: Answer = {
  status: 200,
  why: "looked up among this agent's files only: the turn gets no file",
  keeps: true,
};
const ONLY_MEMBERS: Own = Object.fromEntries(
  (["agent", "privileged agent", "schedule run", "api token"] as const).map(
    (c) => [c, { status: [400, 403], why: "only a member's page sends it" }],
  ),
);
const ONLY_AGENTS: Own = Object.fromEntries(
  (["session", "api token", "schedule run"] as const).map((c) => [
    c,
    { status: [200, 400], why: "only an agent has a sender id" },
  ]),
);
const NO_PAGE: Own = {
  "privileged agent": { status: 403, why: "the page is not the caller's" },
  "api token": { status: 403, why: "the page is not the caller's" },
};

export const AGENT_ROWS: Record<string, RequestRow> = {
  "agents.spawn": {
    alsoReads: {
      pack: "refused: an agent has no pack here",
      instructionsVersion: "a field of the edit, checked for both",
      autoHandoff: "a field of the edit, checked for both",
      autoHandoffTokens: "a field of the edit, checked for both",
      voiceNames: "a field of the edit, checked for both",
    },

    body: (b) => ({
      name: fresh("walk-new"),
      cwd: b.w.srv.workDir,
      roomId: b.bob.room,
    }),
  },
  "agents.kill": { params: async (b) => ({ id: await b.make("agent") }) },
  "agents.revive": {
    params: async (b) => ({ id: await b.make("killedAgent") }),
    body: (b) => ({ roomId: b.bob.room }),
  },
  "agents.update": {
    alsoReads: {
      customInstructions: "an old name, refused",
      customInstructionsVersion: "an old name, refused",
    },
    body: () => ({ name: fresh("walk-renamed") }),
  },
  "agents.setInstructions": {
    body: async (b) => ({
      instructions: "x",
      version: await VERSION(b, `/api/agents/${b.params.id}/instructions`),
    }),
  },
  "agents.previewSystemPrompt": {
    body: async (b) => ({
      agentId: await b.make("agent"),
      roomId: b.bob.room,
      name: "walk",
      agentType: "claude",
      instructions: "",
      privileged: false,
    }),
  },
  "agents.setPrivileged": { body: () => ({ privileged: false }) },
  "agents.setAccess": {
    alsoReads: { pack: "refused with a stop" },
    body: () => ({ access: "standard" }),
  },
  "agents.setManager": { body: (b) => ({ userId: b.bob.userId }) },
  "agents.move": {
    params: async (b) => ({ id: await b.make("agent") }),
    body: (b) => ({ targetRoomId: b.w.shared }),
  },
  "agents.setTopic": { body: () => ({ topic: "walk" }) },
  "agents.sendMessage": {
    copies: {
      "attachments[]":
        "the log keeps each attachment as sent; what reads it knows the fields of Attachment",
    },
    params: async (b) => ({ id: await b.make("agent") }),
    theirs: {
      id: {
        status: 200,
        why: "an agent writes to every agent of the office",
        callers: ["agent", "privileged agent"],
        changes: true,
        keeps: true,
      },
      "appContext.name": {
        status: 409,
        why: "the agent is not the one of Carol's app",
      },
      "attachments[].filename": [
        NO_SUCH_FILE,
        { status: 400, why: "a run sends no file", callers: ["schedule run"] },
      ],
      senderAgentId: [IGNORED_SENDER, NO_SENDER],
    },
    malformed: {
      "attachments[].filename": NO_SUCH_FILE,
      senderAgentId: IGNORED_SENDER,
    },
    bodies: [
      () => text,
      {
        // The message goes to the agent of the app.
        params: async (b) => {
          b.parent.appName = await b.make("app");
          return { id: appRegistry.get(b.parent.appName)!.createdByAgentId! };
        },
        build: (b) => ({
          ...text,
          appContext: {
            name: b.parent.appName,
            registration: appRegistrationGeneration(
              appRegistry.get(b.parent.appName!)!,
            ),
          },
        }),
        own: ONLY_MEMBERS,
      },
      {
        build: async (b) => ({
          ...text,
          attachments: [
            file(await b.make("agentFile", { agentId: b.params.id })),
          ],
        }),
        own: ONLY_MEMBERS,
      },
      {
        build: (b) => ({
          ...text,
          senderAgentId: b.caller.self.agentId ?? "none",
        }),
        own: ONLY_AGENTS,
      },
    ],
  },
  "agents.respondInteraction": { body: () => ({ value: "opus" }) },
  "agents.editMessage": {
    theirs: {
      logEntryId: {
        status: 200,
        why: "the edit runs later and finds no such message in this chat",
      },
    },
    malformed: {
      logEntryId: {
        status: 200,
        why: "the edit runs later and finds no such message in this chat",
      },
    },
    body: () => ({ newText: "bob text 2" }),
  },
  "agents.call": {
    own: {
      session: {
        status: 409,
        why: "no voice key in a test; the agent is read first",
      },
      "privileged agent": { status: 403, why: "only a member calls" },
      "api token": { status: 403, why: "only a member calls" },
    },
    body: () => ({ offerSdp: "v=0" }),
  },
  "agents.callReport": {
    own: {
      "privileged agent": { status: 403, why: "only a member calls" },
      "api token": { status: 403, why: "only a member calls" },
    },
    body: () => ({ callId: "1a2b3c4d", events: [{ at: 0, name: "start" }] }),
  },
  "agents.newConversation": { body: () => ({}) },
  "agents.handoff": { body: () => text },
  "agents.runCommand": {
    params: async (b) => {
      const id = b.caller.self.agentId ?? (await b.make("agent"));
      await b.make("session", { agentId: id });
      return { id };
    },
    body: () => ({ text: "/walk" }),
  },
  "agents.resume": {
    body: async (b) => ({
      sessionId: await b.make("session", { agentId: b.params.id }),
    }),
  },
  "agents.readFile": { body: () => ({ path: "walk.txt" }) },
  "agents.diff": { body: (b) => ({ dir: b.w.srv.workDir }) },
  "agents.editFile": { body: () => ({ path: "walk.txt" }) },
  "agents.terminalCommand": { body: () => ({ command: "ls" }) },
  "agents.runDeniedCommand": {
    theirs: {
      toolUseId: { status: 409, why: "no refused command of this chat" },
    },
    malformed: {
      toolUseId: { status: 409, why: "no refused command of this chat" },
    },

    body: async (b) => ({
      toolUseId: await b.make("deniedCommand", { agentId: b.params.id }),
      command: "echo walk",
    }),
  },
  "agents.logs": {
    theirs: {
      around: { status: 200, why: "not in this session: the answer says so" },
    },

    queries: [
      async (b) => ({
        session: await b.make("session", { agentId: b.params.id }),
      }),
      async (b) => {
        const session = await b.make("session", { agentId: b.params.id });
        return {
          session,
          around: await b.make("logEntry", { agentId: b.params.id }),
        };
      },
    ],
  },
  "agents.openFile": {
    query: (b) => ({ path: walkFile(b) }),
    own: NO_PAGE,
  },
  "agents.closeFile": {
    query: (b) => ({ path: walkFile(b) }),
    own: NO_PAGE,
  },
  "agents.saveFile": {
    body: () => ({
      path: "walk-new.txt",
      content: "x",
      expectedMtime: 0,
      expectedRev: 0,
      force: true,
    }),
  },
  "agents.upload": { body: upload },
  "chatFiles.upload": { body: upload },
  "agents.secretRequest": {
    theirs: {
      member: { status: 422, why: "Carol does not reach this agent's room" },
      secret: { status: 422, why: "no secret of Bob's has this name" },
    },
    bodies: [
      async (b) => ({
        name: fresh("WALK_SECRET").replace("-", "_"),
        app: await b.make("app"),
        member: b.bob.name,
        reason: "walk",
      }),
      async (b) => ({
        kind: "mcp-server",
        name: fresh("walk-mcp"),
        url: "https://mcp.example.com/mcp",
        secret: await b.make("secret"),
        reason: "walk",
      }),
    ],
  },
  "agents.sudoRequest": {
    alsoReads: { room: "refused" },

    body: (b) => ({ command: "ls", reason: "walk", member: b.w.owner.name }),
  },
  "agents.createAsk": {
    copies: {
      "step.limits.areas": "an area that the office does not know is refused",
    },
    theirs: {
      member: {
        status: 422,
        why: "Carol does not reach this agent's room",
      },
      "member[]": {
        status: 422,
        why: "Carol does not reach this agent's room",
      },
      ...Object.fromEntries(
        [
          "step.agentId",
          "step.username",
          "step.roomId",
          "step.sessionPrefix",
          "step.tokenId",
          "step.routeId",
          "step.browserId",
          "step.name",
          "step.set.agentId",
          "step.set.members[]",
          "step.limits.rooms[]",
          "step.rooms[]",
          "step.set.newMembers.rooms[]",
          "step.set.newMembers.addRooms[]",
          "step.set.newMembers.removeRooms[]",
        ].map((field) => [
          field,
          { status: [400, 409, 422], why: "a step names no item of Carol's" },
        ]),
      ),
    },
    bodies: [
      (b) => ({ ...text, member: b.bob.name }),
      (b) => ({ ...text, member: [b.bob.name] }),
      stepAsk(async (b) => ({
        kind: "agent-access",
        agentId: await b.make("agent"),
        access: "chat",
      })),
      stepAsk(async (b) => ({
        kind: "discord-route",
        placeName: "walk",
        agentId: await b.make("agent"),
      })),
      stepAsk(async (b) => ({
        kind: "telegram-route",
        chatName: "walk",
        agentId: await b.make("agent"),
      })),
      stepAsk(async (b) => ({
        kind: "whatsapp-route",
        chatName: "walk",
        agentId: await b.make("agent"),
      })),
      // The other member-* kinds, which name a member or a room, are for an
      // owner: no caller of Bob's completes one.
      stepAsk((b) => ({
        kind: "member-view",
        list: "tucked",
        roomId: b.bob.room,
        on: true,
      })),
      // A room that is not the first of Bob's tabs.
      stepAsk(async (b) => ({
        kind: "room-order",
        rooms: [b.bob.room],
      })),
      stepAsk(async (b) => ({
        kind: "session-revoke",
        username: b.bob.name,
        sessionPrefix: await b.make("signIn"),
      })),
      stepAsk(async (b) => ({
        kind: "api-token-revoke",
        tokenId: await b.make("apiToken"),
      })),
      {
        ...stepAsk((b) => ({
          kind: "api-token",
          name: "walk",
          expiresInDays: 30,
          limits: { areas: { agents: "read" }, rooms: [b.bob.room] },
        })),
        kinds: { "step.name": null },
      },
      stepAsk(async (b) => ({
        kind: "messaging-route",
        routeId: await b.make("whatsappRoute", { maker: undefined }),
        set: { agentId: await b.make("agent") },
      })),
      {
        ...stepAsk(async (b) => ({
          kind: "browser-access",
          browserId: await b.make("browser"),
          set: { members: [b.bob.name] },
        })),
        // A member may share a browser with any member.
        provenBy: {
          "step.set.members[]": "routes-browser-access-asks.test.ts",
        },
        own: {
          any: {
            status: [409, 422],
            why: "the browser is not connected in a test",
          },
        },
      },
      {
        ...stepAsk(async (b) => ({
          kind: "mcp-sign-in",
          name: await b.make("mcpServer"),
        })),
        own: {
          any: { status: [409, 422], why: "the server has no sign-in" },
        },
      },
      {
        ...stepAsk(async (b) => ({
          kind: "secret-delete",
          name: await b.make("secret"),
        })),
        kinds: { "step.name": "secret" },
      },
      {
        build: async (b) => ({
          ...text,
          member: b.w.owner.name,
          step: { kind: "app-public", name: await b.make("app") },
        }),
        kinds: { "step.name": "app" },
        own: {
          any: { status: 409, why: "an app in a test has no sandbox" },
        },
      },
      ...["rooms", "addRooms", "removeRooms"].map((list) => ({
        build: (b: Build) => ({
          ...text,
          member: b.w.owner.name,
          step: {
            kind: "company-access",
            set: { newMembers: { [list]: [b.bob.room] } },
          },
        }),
        own: {
          any: { status: 409, why: "company sign-in is not set up in a test" },
        },
      })),
    ],
  },
  "agents.askHistory": {
    theirs: { member: { status: 200, why: "filters the asks of this agent" } },
    query: (b) => ({ member: b.bob.name }),
  },
  "agents.askEvents": {
    theirs: { askId: { status: 200, why: "filters the asks of this agent" } },
    malformed: {
      askId: { status: 200, why: "filters the asks of this agent" },
    },

    query: async (b) => ({
      askId: await b.make("ask", { agentId: b.params.id }),
    }),
  },
  "agents.editAsk": {
    alsoReads: { member: "refused", room: "refused", page: "refused" },
    closed: [
      {
        fields: [
          "step.agentId",
          "step.username",
          "step.roomId",
          "step.sessionPrefix",
          "step.tokenId",
          "step.routeId",
          "step.browserId",
          "step.name",
          "step.set.agentId",
          "step.set.members[]",
          "step.limits.rooms[]",
          "step.rooms[]",
          "step.set.newMembers.rooms[]",
          "step.set.newMembers.addRooms[]",
          "step.set.newMembers.removeRooms[]",
        ],
        body: async (b) => ({
          step: {
            kind: "agent-access",
            agentId: await b.make("agent"),
            access: "chat",
          },
        }),
        why: "an edit changes only an instructions line, which names no item",
      },
    ],
    body: () => ({ text: "bob text 2" }),
  },
  "agentReference.get": { params: () => ({ topic: "tasks" }) },
  "agents.cancelQueued": {
    params: async (b) => {
      const id = await b.make("agent");
      return {
        id,
        messageId: await b.make("queuedMessage", {
          agentId: id,
          maker: b.caller.self.agentId,
        }),
      };
    },
  },
  "agents.getAskFile": {
    params: async (b) => {
      const id = b.caller.self.agentId ?? (await b.make("agent"));
      const askId = await b.make("ask", { agentId: id });
      return {
        id,
        askId,
        filename: await b.make("askFile", { agentId: id, askId }),
      };
    },
  },
  "agents.previewUrl": {
    own: {
      any: {
        status: 400,
        why: "the caller's own agent is the only one it names; the work needs a real Chrome",
      },
    },
  },
  "agents.browser": {
    provenBy: { browser: "../browser-extension-agent-tabs.test.ts" },
    body: async (b) => ({
      action: "open",
      url: "https://example.com",
      browser: await b.make("browser"),
    }),
    theirs: {
      browser: {
        status: 400,
        why: "no browser of Bob's is connected in a test",
      },
    },
    malformed: {
      browser: {
        status: 400,
        why: "no browser of Bob's is connected in a test",
      },
    },
    own: {
      any: {
        status: 400,
        why: "no browser is connected in a test; the path names the caller itself",
      },
    },
  },
  "agents.computer": {
    body: async (b) => ({
      action: "apps",
      computer: await b.make("computer"),
    }),
    own: {
      any: { status: 409, why: "the computer is not connected in a test" },
    },
  },
  "agents.endCall": {
    own: {
      any: {
        status: 409,
        why: "no member is on a call; the path names the caller itself",
      },
    },
  },
  "agents.abort": {
    params: async (b) => {
      const id = await b.make("agent");
      await must(b.w, "POST", `/api/agents/${id}/messages`, as(b.bob), {
        text: HOLD,
      });
      return { id };
    },
  },
  "agents.sendNow": {
    params: async (b) => {
      const id = await b.make("agent");
      await b.make("queuedMessage", { agentId: id });
      return { id };
    },
  },
};
