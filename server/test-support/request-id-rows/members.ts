// The rows of a member's own settings and sign-ins, and of the tasks.
import { type RequestRow, text, VERSION } from "./row.ts";

export const MEMBER_ROWS: Record<string, RequestRow> = {
  "prefs.update": {
    theirs: {
      "inboxDismissed[]": {
        status: 204,
        why: "a mark in Bob's own list, compared with his asks only",
        keeps: true,
      },
    },
    malformed: {
      "inboxDismissed[]": {
        status: 204,
        why: "a mark in Bob's own list, compared with his asks only",
        keeps: true,
      },
    },

    body: async (b) => ({ inboxDismissed: [await b.make("ask")] }),
  },
  "memberVoice.update": {
    alsoReads: Object.fromEntries(
      ["language", "theme", "recordingWords", "inboxDismissed", "name"].map(
        (n) => [n, "a field of another preferences route, refused"],
      ),
    ),
    body: () => ({ voiceInput: "browser" }),
  },
  "pagerSettings.update": {
    alsoReads: { name: "refused" },
    body: () => ({
      repeatMinutes: null,
      pagesRing: false,
      askRings: "urgent",
      messageRings: "once",
      answerRings: "once",
    }),
  },
  "pushDevices.add": {
    body: () => ({
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      keys: {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
      label: "walk",
      kind: "browser",
    }),
  },
  "pushPhones.add": {
    body: () => ({
      secretHash: "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
      address: `1.${"A".repeat(279)}`,
      label: "walk",
    }),
  },
  "apiTokens.mint": {
    copies: {
      "limits.areas": "an area that the office does not know is refused",
    },
    theirs: {
      "limits.rooms[]": { status: 422, why: "a room Bob does not reach" },
    },

    body: (b) => ({
      name: "walk",
      expiresInDays: 30,
      limits: { areas: { agents: "read" }, rooms: [b.bob.room] },
    }),
  },
  "apiTokenInbox.list": {},
  "apiTokenInbox.send": { body: () => text },
  "users.setInstructions": {
    body: async (b) => ({
      instructions: "x",
      version: await VERSION(b, `/api/users/${b.params.username}/instructions`),
    }),
  },
  "users.setPinned": {
    body: async (b) => ({ pinned: [await b.make("agent")] }),
  },
  "users.update": {
    alsoReads: { instructions: "refused: it has its own route" },
    closed: [
      {
        fields: ["allowedRooms[]"],
        body: (b) => ({ allowedRooms: [b.bob.room] }),
        why: "only an owner sets rooms",
      },
    ],

    own: {
      "privileged agent": {
        status: 403,
        why: "an agent changes only a member's name",
      },
    },
    body: () => ({ avatarColor: "#112233" }),
  },
  "validate.cwd": { body: (b) => ({ cwd: b.w.srv.workDir }) },
  "validate.env": {
    own: {
      "privileged agent": {
        status: 403,
        why: "only a member checks their variables",
      },
    },
    body: (b) => ({ scope: "user", username: b.bob.name }),
  },
  "tasks.list": {
    theirs: {
      ids: { status: 200, why: "the ids filter the tasks of Bob's board" },
    },
    malformed: {
      ids: { status: 200, why: "the ids filter the tasks of Bob's board" },
    },
    blank: ["roomId"],

    queries: [
      (b) => ({ roomId: b.bob.room }),
      async (b) => ({ ids: await b.make("task") }),
    ],
  },
  "tasks.create": {
    alsoReads: { status: "refused: a new task is open" },
    blank: ["roomId"],
    body: (b) => ({ title: "walk", roomId: b.bob.room }),
  },
  "tasks.update": {
    blank: ["roomId"],
    body: async (b) => ({
      version: await VERSION(b, `/api/tasks/${b.params.id}`),
      roomId: b.bob.room,
    }),
  },
  "tasks.claim": { body: () => ({ assignee: "walk" }) },
  "users.delete": {
    reopen: true,
  },
  "sessions.logout": {
    theirs: {
      "pushDevices[]": {
        status: 204,
        why: "looked up in Bob's own list, and skipped when it is not there",
      },
    },
    own: {
      session: {
        status: 401,
        why: "the request before it, with Carol's id, ended Bob's session",
      },
    },
    body: async (b) => ({ pushDevices: [await b.make("pushDevice")] }),
    reopen: true,
  },
};
