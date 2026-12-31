// The rows of the rooms, the members' chats, the asks and the pager.
import { agentAuth, as, fresh, must } from "../request-id-world.ts";
import { file, type RequestRow, text, upload, VERSION } from "./row.ts";

export const CHAT_ROWS: Record<string, RequestRow> = {
  "rooms.swapDesks": { body: () => ({ deskA: 0, deskB: 1 }) },
  "secretRequests.save": {
    bodies: [
      () => ({ value: "bob-value" }),
      {
        params: async (b) => {
          const id = await b.make("agent");
          const requestId = await b.make("secretRequest", { agentId: id });
          return { id, requestId };
        },
        build: async (b) => ({ copyFrom: await b.make("secret") }),
        provenBy: { copyFrom: "../secret-requests-member.test.ts" },
        own: {
          any: { status: 403, why: "the manager has nothing to copy" },
        },
      },
    ],
  },
  "asks.reply": {
    params: async (b) => {
      const id = await b.make("agent");
      b.parent.agentId = id;
      const ask = (await must(
        b.w,
        "POST",
        `/api/agents/${id}/asks`,
        agentAuth(id),
        { ...text, automateText: "walk line" },
      )) as { id: string };
      return { askId: ask.id };
    },
    theirs: {
      "rule.targetId": { status: 409, why: "not the rule of this ask" },
    },
    body: (b) => ({
      ...text,
      rule: { scope: "agent", targetId: b.parent.agentId, line: "walk line" },
    }),
  },
  "asks.dismiss": {
    params: async (b) => {
      const id = await b.make("agent");
      b.parent.agentId = id;
      const ask = (await must(
        b.w,
        "POST",
        `/api/agents/${id}/asks`,
        agentAuth(id),
        { ...text, automateText: "walk line" },
      )) as { id: string };
      return { askId: ask.id };
    },
    theirs: {
      "rule.targetId": { status: 409, why: "not the rule of this ask" },
    },
    body: (b) => ({
      rule: { scope: "agent", targetId: b.parent.agentId, line: "walk line" },
    }),
  },
  "asks.simplify": {
    alsoReads: { text: "refused", automate: "refused", rule: "refused" },
    body: () => ({}),
  },
  "asks.rewrite": {
    alsoReads: { rule: "refused" },
    body: () => text,
  },
  "asks.postpone": {
    params: async (b) => {
      const id = await b.make("agent");
      b.parent.agentId = id;
      const ask = (await must(
        b.w,
        "POST",
        `/api/agents/${id}/asks`,
        agentAuth(id),
        { ...text, automateText: "walk line" },
      )) as { id: string };
      return { askId: ask.id };
    },
    theirs: {
      "rule.targetId": { status: 409, why: "not the rule of this ask" },
    },
    body: (b) => ({
      rule: { scope: "agent", targetId: b.parent.agentId, line: "walk line" },
    }),
  },
  "asks.setPriority": { body: () => ({ priority: "P2" }) },
  "asks.simplifyUndo": {
    alsoReads: { text: "refused", automate: "refused", rule: "refused" },

    params: async (b) => {
      const askId = await b.make("ask");
      await must(b.w, "POST", `/api/asks/${askId}/simplify`, as(b.bob), {});
      return { askId };
    },
    body: () => ({}),
  },
  "asks.runAction": {
    params: async (b) => {
      const id = await b.make("agent");
      const ask = (await must(
        b.w,
        "POST",
        `/api/agents/${id}/asks`,
        agentAuth(id),
        {
          ...text,
          step: { kind: "discord-route", placeName: "walk", agentId: id },
        },
      )) as { id: string };
      return { askId: ask.id };
    },
    body: async (b) => ({
      botId: await b.make("discordBot"),
      guildId: "1200000000000000001",
      scope: "server",
      targetId: "1200000000000000001",
    }),
    provenBy: { botId: "routes-action-asks-discord.test.ts" },
    theirs: { botId: { status: [400, 409, 422], why: "no bot of Bob's" } },
    own: {
      any: {
        status: [400, 409, 422],
        why: "the bot has no connection in a test",
      },
    },
  },
  "asks.runCommand": { body: () => ({ command: "echo walk" }) },
  "asks.computerAnswer": {
    provenBy: { askId: "../computer-prompts.test.ts" },
    own: { any: { status: 404, why: "no computer asks in a test" } },
    body: () => ({ answer: "once" }),
  },
  "membersChat.page": {
    malformed: {
      before: {
        status: 200,
        why: "an unknown message id starts at the newest",
      },
    },

    theirs: {
      before: { status: 200, why: "every member reads and uses the lobby" },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },

    query: async (b) => ({ before: await b.make("lobbyMessage") }),
  },
  "membersChat.post": {
    theirs: {
      replyTo: {
        status: 201,
        why: "every member reads and uses the lobby",
        keeps: true,
      },
      "attachments[].filename": {
        status: 201,
        why: "every member reads and uses the lobby",
        keeps: true,
      },
    },
    malformed: {
      "attachments[].filename": { status: 400, why: "no such file" },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },

    body: async (b) => ({
      ...text,
      replyTo: await b.make("lobbyMessage"),
      attachments: [file(await b.make("lobbyFile"))],
    }),
  },
  "membersChat.pin": {
    theirs: {
      id: {
        status: 200,
        why: "every member reads and uses the lobby",
        changes: true,
        keeps: true,
      },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },
    body: () => ({ active: true }),
  },
  "membersChat.thumbsUp": {
    theirs: {
      id: {
        status: 200,
        why: "every member reads and uses the lobby",
        changes: true,
        keeps: true,
      },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },
    body: () => ({ active: true }),
  },
  "membersChat.edit": {
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },
    body: () => text,
  },
  "membersChat.markRead": {
    malformed: {
      lastReadId: {
        status: 200,
        why: "an unknown message id leaves the read mark",
      },
    },

    theirs: {
      lastReadId: {
        status: 200,
        why: "every member reads and uses the lobby",
        keeps: true,
      },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },

    body: async (b) => ({ lastReadId: await b.make("lobbyMessage") }),
  },
  "membersChat.upload": { body: upload },
  "roomChat.page": {
    theirs: {
      before: {
        status: 200,
        why: "an unknown message id starts at the newest of this chat",
      },
    },
    malformed: {
      before: {
        status: 200,
        why: "an unknown message id starts at the newest of this chat",
      },
    },

    query: async (b) => ({ before: await b.make("roomMessage") }),
  },
  "roomChat.post": {
    theirs: {
      "attachments[].filename": {
        status: 400,
        why: "no such file in this chat",
      },
    },

    body: async (b) => ({
      ...text,
      replyTo: await b.make("roomMessage"),
      attachments: [file(await b.make("roomFile"))],
    }),
  },
  "roomChat.pin": { body: () => ({ active: true }) },
  "roomChat.thumbsUp": { body: () => ({ active: true }) },
  "roomChat.edit": {
    own: {
      agent: { status: 403, why: "a standard agent changes only its own" },
    },
    body: () => text,
  },
  "roomChat.markRead": {
    theirs: {
      lastReadId: {
        status: 200,
        why: "an unknown message id leaves the read mark",
      },
    },
    malformed: {
      lastReadId: {
        status: 200,
        why: "an unknown message id leaves the read mark",
      },
    },
    own: { agent: { status: 403, why: "a standard agent has no read mark" } },

    body: async (b) => ({ lastReadId: await b.make("roomMessage") }),
  },
  "roomChat.upload": { body: upload },
  "memberDms.page": {
    theirs: {
      username: { status: 200, why: "Bob's own chat with Carol" },
      before: {
        status: 200,
        why: "an unknown message id starts at the newest of this chat",
      },
    },
    malformed: {
      before: {
        status: 200,
        why: "an unknown message id starts at the newest of this chat",
      },
    },

    query: async (b) => ({ before: await b.make("dmMessage") }),
  },
  "memberDms.post": {
    theirs: {
      username: {
        status: 400,
        why: "the file is not in Bob's chat with Carol",
      },
      "attachments[].filename": {
        status: 400,
        why: "no such file in this chat",
      },
    },

    body: async (b) => ({
      ...text,
      replyTo: await b.make("dmMessage"),
      attachments: [file(await b.make("dmFile"))],
    }),
  },
  "memberDms.thumbsUp": { body: () => ({ active: true }) },
  "memberDms.edit": { body: () => text },
  "memberDms.markRead": {
    theirs: {
      username: { status: 200, why: "Bob's own chat with Carol" },
      lastReadId: {
        status: 200,
        why: "an unknown message id leaves the read mark",
      },
    },
    malformed: {
      lastReadId: {
        status: 200,
        why: "an unknown message id leaves the read mark",
      },
    },

    body: async (b) => ({ lastReadId: await b.make("dmMessage") }),
  },
  "memberDms.upload": {
    theirs: {
      username: { status: 200, why: "Bob's own chat with Carol", keeps: true },
    },
    body: upload,
  },
  "floors.add": { body: () => ({ url: "https://other.example.com" }) },
  "floors.name": { query: () => ({ url: "https://other.example.com" }) },
  "rooms.create": { body: () => ({ name: fresh("walk-room") }) },
  "rooms.close": { params: async (b) => ({ roomId: await b.make("room") }) },
  "rooms.rename": { body: () => ({ name: fresh("walk-room") }) },
  "rooms.setInstructions": {
    body: async (b) => ({
      instructions: "x",
      version: await VERSION(b, `/api/rooms/${b.params.roomId}/instructions`),
    }),
  },
  "view.setOrder": {
    theirs: {
      "order[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    malformed: {
      "order[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    body: (b) => ({ order: [b.bob.room] }),
  },
  "view.setShown": {
    theirs: {
      "shown[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    malformed: {
      "shown[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    body: (b) => ({ shown: [b.bob.room] }),
  },
  "view.setNotifRooms": {
    theirs: {
      "notifRooms[]": {
        status: 204,
        why: "an id of no room of Bob's is left out",
      },
    },
    malformed: {
      "notifRooms[]": {
        status: 204,
        why: "an id of no room of Bob's is left out",
      },
    },
    body: (b) => ({ notifRooms: [b.bob.room] }),
  },
  "view.setTucked": {
    theirs: {
      "tucked[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    malformed: {
      "tucked[]": { status: 204, why: "an id of no room of Bob's is left out" },
    },
    body: (b) => ({ tucked: [b.bob.room] }),
  },
  "view.setPushRooms": {
    theirs: {
      "pushRooms[]": {
        status: 204,
        why: "an id of no room of Bob's is left out",
      },
    },
    malformed: {
      "pushRooms[]": {
        status: 204,
        why: "an id of no room of Bob's is left out",
      },
    },
    body: (b) => ({ pushRooms: [b.bob.room] }),
  },
  "view.setPinned": {
    theirs: {
      "pinned[]": {
        status: 204,
        why: "a pin in Bob's own list; the sidebar shows it only with the room",
        keeps: true,
      },
    },
    malformed: {
      "pinned[]": { status: 204, why: "an id of no agent is left out" },
    },
    body: async (b) => ({ pinned: [await b.make("agent")] }),
  },
  "view.markInboxSeen": {
    theirs: {
      "keys[]": {
        status: 204,
        why: "a mark in Bob's own list, compared with his asks only",
        keeps: true,
      },
    },
    malformed: {
      "keys[]": {
        status: 204,
        why: "a mark in Bob's own list, compared with his asks only",
        keeps: true,
      },
    },
    body: async (b) => ({ keys: [await b.make("ask")] }),
  },
  "pager.raise": { body: () => ({ title: "walk" }) },
  "pager.list": {
    theirs: { before: { status: 400, why: "no page of Bob's list" } },

    queries: [
      (b) => ({ roomId: b.bob.room }),
      async (b) => ({
        state: "resolved",
        before: await b.make("resolvedPage"),
      }),
    ],
  },
  "pager.appRaise": { body: () => ({ title: "walk" }) },
  "pager.appResolve": { body: async (b) => ({ id: await b.make("appPage") }) },
  "asks.appCreate": {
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
          ...text,
          step: {
            kind: "agent-access",
            agentId: await b.make("agent"),
            access: "chat",
          },
        }),
        why: "an app's ask has no step",
      },
    ],

    theirs: {
      member: {
        status: 422,
        why: "a member who does not reach the app's room",
      },
      "member[]": {
        status: 422,
        why: "a member who does not reach the app's room",
      },
    },

    bodies: [
      (b) => ({ ...text, member: b.bob.name }),
      (b) => ({ ...text, member: [b.bob.name] }),
    ],
  },
  "asks.appEdit": {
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
        why: "an app's ask has no step",
      },
    ],
    body: () => ({ text: "bob text 2" }),
  },
  "asks.getFile": {
    params: async (b) => {
      const id = b.caller.self.agentId ?? (await b.make("agent"));
      const askId = await b.make("ask", { agentId: id });
      return {
        askId,
        filename: await b.make("askFile", { agentId: id, askId }),
      };
    },
  },
  "membersChat.getFile": {
    theirs: {
      filename: { status: 200, why: "every member reads and uses the lobby" },
    },
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },
  },
  "membersChat.delete": {
    own: {
      agent: { status: 403, why: "a standard agent does not reach the lobby" },
    },
  },
  "roomChat.delete": {
    own: {
      agent: { status: 403, why: "a standard agent changes only its own" },
    },
  },
  "asks.ack": {
    params: async (b) => {
      const id = await b.make("agent");
      const ask = await must(
        b.w,
        "POST",
        `/api/agents/${id}/asks`,
        agentAuth(id),
        { ...text, page: true },
      );
      return { askId: ask.id };
    },
  },
  "pager.ack": {
    own: {
      agent: { status: 404, why: "only a member answers a page" },
      "privileged agent": { status: 404, why: "only a member answers a page" },
      app: { status: 404, why: "only a member answers a page" },
    },
  },
  "pager.resolve": {
    own: { app: { status: 404, why: "an app closes only its own pages" } },
  },
};
