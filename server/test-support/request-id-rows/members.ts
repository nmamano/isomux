// The rows of a member's own settings and sign-ins, and of the tasks.
import { type RequestRow, text, VERSION } from "./row.ts";

// A phone's new address. Its secret is not the one of Carol's device: Bob
// knows only the id of hers.
const newPhone = (replaces: string) => ({
  endpoint: `https://push.isomux.com/send/${crypto.randomUUID()}`,
  keys: {
    p256dh:
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "AAAAAAAAAAAAAAAAAAAAAA",
  },
  label: "walk",
  replaces,
});
const AFTER_A_PRESS = {
  status: 200,
  why: "Bob pressed the button: his phone is saved, and Carol's device stays",
};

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
    body: () => ({ repeatMinutes: null }),
  },
  "pushDevices.add": {
    theirs: {
      replaces: [
        { status: 409, why: "the old device is not in Bob's list" },
        AFTER_A_PRESS,
      ],
    },
    malformed: { replaces: AFTER_A_PRESS },
    bodies: [
      async (b) => newPhone(await b.make("pushDevice")),
      async (b) => ({
        ...newPhone(await b.make("pushDevice")),
        asked: true,
      }),
    ],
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
    reopen: true,
  },
};
