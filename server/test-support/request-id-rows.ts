// What each field of a request holds (FIELDS, PATH_FIELDS), and for each route
// a request that must succeed for its caller (REQUESTS). routes-request-ids
// tests both against the route table: a field or a route with no row, and a
// row nothing uses, turn it red.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appRegistrationGeneration, appRegistry } from "../app-registry.ts";
import {
  HOLD,
  agentAuth,
  as,
  fresh,
  must,
  type Caller,
  type CallerName,
  type Kind,
  type Parent,
  type Person,
  type World,
} from "./request-id-world.ts";

export type FieldClass =
  // The id or name of an item, made by MAKE in request-id-world.ts.
  | { item: Kind }
  // A file path. Its rules are not about ids; `test` covers them.
  | { path: string }
  // Text that names no item. A field called id, *Id, *Ids or *Prefix says why.
  // `test`: the test of the office's own check of it.
  | { plain: true | string; test?: string };

const item = (kind: Kind): FieldClass => ({ item: kind });
const plain: FieldClass = { plain: true };
const because = (why: string, test?: string): FieldClass => ({
  plain: why,
  ...(test ? { test } : {}),
});
// A test file is named from this folder.
const path = (test: string): FieldClass => ({ path: test });

// A path parameter by the literal segment before it.
export const PATH_FIELDS: Record<string, FieldClass> = {
  "account-usage/:rowId": because(
    "a row of the office's own provider accounts",
  ),
  "agent-reference/:topic": plain,
  "agents/:id": item("agent"),
  "files/:id": item("agent"),
  "images/:id": item("agent"),
  "upload/:id": item("agent"),
  "api-token-inboxes/:tokenId": item("apiToken"),
  "api-tokens/:id": item("apiToken"),
  "apps/:name": item("app"),
  "asks/:askId": item("ask"),
  "app asks/:askId": item("appAsk"),
  "backends/:agentType": plain,
  "bots/:botId": item("discordBot"),
  "browsers/:id": item("browser"),
  "computers/:id": item("computer"),
  "cronjobs/:id": item("schedule"),
  "env/:name": item("envName"),
  "exports/:id": because("only an owner exports"),
  "floors/:id": because("every member removes any floor"),
  "interactions/:interactionId": item("interaction"),
  "invites/:tokenPrefix": item("signInLink"),
  "mcp-servers/:name": item("mcpServer"),
  "members-chat/:id": item("lobbyMessage"),
  "pager/:id": item("page"),
  "provider-accounts/:provider": plain,
  "push-devices/:id": item("pushDevice"),
  "queue/:messageId": item("queuedMessage"),
  "removed-members/:id": because("only an owner restores or purges a member"),
  "rooms/:roomId": item("room"),
  "runs/:runId": item("run"),
  "scheduled-messages/:scheduledId": item("scheduledMessage"),
  "secret-requests/:requestId": item("secretRequest"),
  "secrets/:name": item("secret"),
  "sessions/:sessionPrefix": item("signIn"),
  "sudo-requests/:requestId": because("only an owner answers a sudo request"),
  "tasks/:id": item("task"),
  "terminal-recordings/:id": because("only an owner reads recordings"),
  "unknown-email-cards/:askId": because("only an owner has these cards"),
  "users/:username": item("member"),
  "webhooks/:id": item("webhook"),
  "users.read username": item("stranger"),
  "users.readInstructions username": item("stranger"),
  "rooms chat/:id": item("roomMessage"),
  "users chat/:id": item("dmMessage"),
  "messages/:logEntryId": item("logEntry"),
  "runs messages/:logEntryId": item("runLogEntry"),
  "whatsapp routes/:routeId": item("whatsappRoute"),
  "telegram routes/:routeId": item("telegramRoute"),
  "discord routes/:routeId": item("discordRoute"),
  "messaging routes/:routeId": item("agentRoute"),
  "agents files/:filename": item("agentFile"),
  "files/:filename": item("agentFile"),
  "images/:filename": item("agentFile"),
  "agents asks files/:filename": item("askFile"),
  "asks files/:filename": item("askFile"),
  "members-chat files/:filename": item("lobbyFile"),
  "rooms chat files/:filename": item("roomFile"),
  "users chat files/:filename": item("dmFile"),
};

const OUTSIDE = because("an id of the outside service, which its API checks");
const OWN_KEY = because(
  "a key the caller chooses; it is looked up among the caller's own",
);

// Text, a choice or a number: names no item. "" is a body the handler reads
// itself.
const PLAIN = [
  "",
  "step.scope",
  "step.email",
  "step.avatarColor",
  "step.avatarVariant",
  "step.publicOrigin",
  "step.target",
  "step.placeName",
  "step.chatName",
  "step.phone",
  "step.trigger",
  "step.replyMode",
  "step.prefix",
  "step.line",
  "step.osUser",
  "step.set{key}",
  "step.set{*}",
  "back",
  "killed",
  "limit",
  "before",
  "profileKey",
  "name",
  "instructions",
  "outfit.color",
  "outfit.hair",
  "outfit.skin",
  "modelFamily",
  "model",
  "instructionsVersion",
  "version",
  "memory",
  "topic",
  "text",
  "appContext.view.path",
  "appContext.view.title",
  "device",
  "timeZone",
  "attachments[].originalName",
  "attachments[].mediaType",
  "deliverAt",
  "callHeard",
  "value",
  "newText",
  "offerSdp",
  "lines",
  "commit",
  "command",
  "url",
  "selector",
  "label",
  "element",
  "keys",
  "q",
  "regex",
  "tier",
  "kind",
  "window",
  "after",
  "content",
  "hosts[]",
  "form.header",
  "form.param",
  "reason",
  "password",
  "prompt",
  "link",
  "options[]",
  "recommended",
  "recommendedTag",
  "recommendedText",
  "automateText",
  "automateScope",
  "priority",
  "commands[]",
  "download",
  "automate",
  "rule.line",
  "backRoom",
  "repo",
  "labels[]",
  "phone",
  "prefix",
  "token",
  "values{key}",
  "values{*}",
  "notes{key}",
  "notes{*}",
  "note",
  "exchange.url",
  "exchange.body.idField",
  "exchange.body.secretField",
  "exchange.params{key}",
  "exchange.params{*}",
  "exchange.tokenField",
  "exchange.expiryField",
  "oauth.clientSecret",
  "secret",
  "state",
  "code",
  "entry.region",
  "entry.credential.apiKey",
  "entry.credential.secretAccessKey",
  "entry.credential.json",
  "refresh",
  "recordingWords[].word",
  "recordingWords[].standIn",
  "webhookUrl",
  "email",
  "endpoint",
  "keys.p256dh",
  "keys.auth",
  "avatarColor",
  "osUser",
  "actorKind",
  "operation",
  "from",
  "to",
  "host",
  "user",
  "preset",
  "publicOrigin",
  "tag",
  "provider",
  "status",
  "title",
  "description",
  "body",
  "registration",
  "v",
  "signatureHeader",
  "eventHeader",
  "deliveryHeader",
  "rules[].event",
  "rules[].match{key}",
  "rules[].match{*}",
  "rules[].args{key}",
  "rules[].args{*}",
  "target.note",
  "event",
  "payload",
  "scope",
  "language",
  "keywords",
  "schedule.timeZone",
  "r",
  "mode",
  "issuer",
  "clientSecret",
  "domain",
  "groupsClaim",
];

// A body or query field by its name. A field that means two things has a row
// under "<opId> <name>", which wins.
export const FIELDS: Record<string, FieldClass> = {
  // Ids and names of items.
  agentId: item("agent"),
  "target.agentId": item("agent"),
  targetAgentId: item("agent"),
  messageTargetAgentId: item("agent"),
  createdByAgentId: item("agent"),
  senderAgentId: item("agent"),
  assignee: because("the board keeps any name: it gives the name no reach"),
  "agents.logs session": item("session"),
  "agents.logs around": item("logEntry"),
  sessionId: item("session"),
  roomId: item("room"),
  targetRoomId: item("room"),
  "order[]": item("room"),
  "shown[]": item("room"),
  callId: because("the page makes it up for one call; it is only logged"),
  "notifRooms[]": item("room"),
  "tucked[]": item("room"),
  "pushRooms[]": item("room"),
  "allowedRooms[]": item("room"),
  "limits.rooms[]": item("room"),
  "pinned[]": item("agent"),
  "target.cronjobId": item("schedule"),
  ids: item("task"),
  askId: item("ask"),
  "step.agentId": item("agent"),
  "step.set.agentId": item("agent"),
  "step.username": item("member"),
  "step.set.members[]": item("member"),
  "step.roomId": item("room"),
  "step.limits.rooms[]": item("room"),
  "step.sessionPrefix": item("signIn"),
  "step.tokenId": item("apiToken"),
  "step.routeId": item("whatsappRoute"),
  "step.browserId": item("browser"),
  "step.name": item("mcpServer"),
  copyFrom: item("secret"),
  "agents.secretRequest app": item("app"),
  "agents.secretRequest secret": item("secret"),
  "agents.browser browser": item("browser"),
  "agents.browser target": because(
    "a tab that the member offered; the browser part compares it with the offers",
  ),
  applicationId: OUTSIDE,
  "asks.appCreate member": item("stranger"),
  "asks.appCreate member[]": item("stranger"),
  "apps[]": item("app"),
  "appContext.name": item("app"),
  "apps.mintSignIn app": item("app"),
  userId: item("memberId"),
  username: item("member"),
  member: item("member"),
  "member[]": item("member"),
  "access.members[]": item("memberId"),
  "from.members[]": item("memberId"),
  "agents.sudoRequest member": item("member"),
  "agents.sendMessage attachments[].filename": item("agentFile"),
  "membersChat.post attachments[].filename": item("lobbyFile"),
  "roomChat.post attachments[].filename": item("roomFile"),
  "memberDms.post attachments[].filename": item("dmFile"),
  "membersChat.post replyTo": item("lobbyMessage"),
  "roomChat.post replyTo": item("roomMessage"),
  "memberDms.post replyTo": item("dmMessage"),
  "membersChat.markRead lastReadId": item("lobbyMessage"),
  "roomChat.markRead lastReadId": item("roomMessage"),
  "memberDms.markRead lastReadId": item("dmMessage"),
  "membersChat.page before": item("lobbyMessage"),
  "roomChat.page before": item("roomMessage"),
  "memberDms.page before": item("dmMessage"),
  "pager.list before": item("resolvedPage"),
  "pager.appResolve id": item("appPage"),
  "keys[]": item("ask"),
  "inboxDismissed[]": item("ask"),
  "rule.targetId": item("agent"),
  scopeId: item("agent"),
  toolUseId: item("deniedCommand"),
  "mcpServers.create secret": item("secret"),
  "mcpServers.update secret": item("secret"),
  "agents.computer computer": item("computer"),
  botId: item("discordBot"),
  offer: item("companyOffer"),

  // File paths.
  cwd: path("folder-rules-failure.test.ts"),
  dir: path("routes-affordances.test.ts"),
  path: path("routes-affordances.test.ts"),
  "agents.openFile path": path("routes-editor-rest.test.ts"),
  "agents.saveFile path": path("routes-editor-rest.test.ts"),
  "agents.closeFile path": path("routes-editor-rest.test.ts"),
  "skills.readFile path": path("../routes/handlers/skills.test.ts"),
  "skills.saveFile path": path("../routes/handlers/skills.test.ts"),
  "skills.deleteFile path": path("../routes/handlers/skills.test.ts"),
  "apps.setThumbnail path": path("routes-apps-thumbnail.test.ts"),
  "editFiles[]": path("asks-affordances.test.ts"),
  "readFiles[]": path("asks-affordances.test.ts"),
  "messaging.reply files[]": path("routes-discord-files.test.ts"),

  // Text that looks like an id and names no office item.
  guildId: OUTSIDE,
  targetId: OUTSIDE,
  channelId: because(
    "a channel of the outside service, which the office compares with the route",
    "../discord/replies.test.ts",
  ),
  discordUserId: OUTSIDE,
  "messaging.reply replyTo": OUTSIDE,
  "oauth.clientId": OUTSIDE,
  clientId: OUTSIDE,
  "entry.projectId": OUTSIDE,
  "entry.credential.accessKeyId": OUTSIDE,
  "files[].name": path("routes-uploads-rest.test.ts"),
  "audio.name": because("only its ending is read"),
  "exchange.id": because("the client id that goes to the outside service"),
  clientMessageId: OWN_KEY,
  key: OWN_KEY,
  preflightId: because("only an owner moves an office in"),
  chat: OUTSIDE,
  app: because("a program on the member's own computer"),
  actorId: because("only an owner reads the audit log"),
  ownerId: because("only an owner reads the audit log"),
  "audit.list targetId": because("only an owner reads the audit log"),
  secretName: because("only an owner links a repository"),
  ...Object.fromEntries(PLAIN.map((name) => [name, plain])),
};

// What a request is built from: the caller, Bob's items in the path, and a
// maker of his other items.
export interface Build {
  w: World;
  bob: Person;
  caller: Caller;
  params: Record<string, string>;
  parent: Parent;
  make: (kind: Kind, parent?: Parent) => Promise<string>;
}

// An answer other than the usual one, and why it is right.
export interface Answer {
  status: number | readonly number[];
  why: string;
  // The id is kept in a record of Bob's.
  keeps?: true;
  // The answer holds text of Carol's that Bob may read.
  shows?: true;
  // The request may change Carol's item.
  changes?: true;
  // Only for these callers.
  callers?: readonly CallerName[];
}

type Own = Partial<Record<CallerName | "any", Answer>>;
type MakeBody = (b: Build) => unknown;
type MakeQuery = (
  b: Build,
) => Record<string, string> | Promise<Record<string, string>>;
// By field: the test that sends another member's id. For a field where the
// walk cannot tell the ids apart: Bob's own gets the same answer as Carol's.
type ProvenBy = Record<string, string>;
// One body or query of several, with what holds for it alone.
export interface Variant<Make = MakeBody> {
  build: Make;
  // The kind of a field that names another item here, null for no item.
  kinds?: Record<string, Kind | null>;
  // Path parameters of this body alone.
  params?: (
    b: Build,
  ) => Record<string, string> | Promise<Record<string, string>>;
  own?: Own;
  provenBy?: ProvenBy;
}

export interface RequestRow {
  // Bodies (or query strings) that succeed. Each id field of the route is in
  // one of them, with an item of Bob's.
  body?: MakeBody;
  bodies?: (MakeBody | Variant)[];
  // Fields that no caller of Bob's may send: each body, with Bob's own items,
  // is refused.
  closed?: { fields: readonly string[]; body: MakeBody; why: string }[];
  // Names the handler reads only to refuse them or to pass them on.
  alsoReads?: Record<string, string>;
  // The parts of the body that the handler copies ("the body" for all of
  // it), and what keeps an undeclared name of the copy from being read.
  copies?: Record<string, string>;
  provenBy?: ProvenBy;
  query?: MakeQuery;
  queries?: (MakeQuery | Variant<MakeQuery>)[];
  // Path parameters that are not a new item of the kind.
  params?: (
    b: Build,
  ) => Record<string, string> | Promise<Record<string, string>>;
  // By field: the answer to the id of Carol's item, when it is not 403 or 404.
  // "every path id": all of them Carol's at once.
  theirs?: Record<string, Answer | readonly Answer[]>;
  // By field: the answer to an id of no valid shape, when it is not a 4xx.
  malformed?: Record<string, Answer | readonly Answer[]>;
  // By caller, or for every caller: the answer to the request with Bob's own
  // items, when it is not 2xx.
  own?: Own;
  // The fields where an empty id means "none".
  blank?: readonly string[];
  // The walk does not call the route: it holds no id, and why it cannot run.
  skip?: string;
  // Ends something of Bob's that later routes need: the walk opens a new office
  // after it.
  reopen?: true;
}

// A page's socket, whose first message names the connection.
interface Page {
  messages: unknown[];
}
const connectionOf = (page: Page) =>
  (
    page.messages.find(
      (m) => (m as { type?: string }).type === "session_context",
    ) as { context: { connectionId: string } }
  ).context.connectionId;
interface HeaderIds {
  own: (o: { socket: Page }) => string;
  theirs: (o: { carolSocket: Page }) => string;
}
const CONNECTION: Record<string, HeaderIds> = {
  "X-Isomux-Connection-Id": {
    own: (o) => connectionOf(o.socket),
    theirs: (o) => connectionOf(o.carolSocket),
  },
};

// A header with an id, by route.
export const HEADERS: Record<string, Record<string, HeaderIds>> = {
  "agents.openFile": CONNECTION,
  "agents.closeFile": CONNECTION,
};

const NO_OTHER_NAME =
  "refused before the copy when it has a name that the request type does not";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const text = { text: "bob text" };
const file = (filename: string) => ({
  filename,
  originalName: filename,
  mediaType: "text/plain",
  size: 8,
});
const upload = () => {
  const form = new FormData();
  form.append("file", new File(["bob text"], "up.txt", { type: "text/plain" }));
  return form;
};
const VERSION = async (b: Build, at: string, key = "version") => {
  const res = await b.w.srv.http(at, { rawSessionId: b.bob.session });
  return ((await res.json()) as Record<string, unknown>)[key];
};

// The new text of a memory that Bob may read.
const memoryText = async (b: Build, scope: string, scopeId: string) => ({
  scope,
  scopeId,
  text: "walk",
  version: await VERSION(b, `/api/memory?scope=${scope}&scopeId=${scopeId}`),
});

// An ask of the member who manages the agent, with a step.
const stepAsk = (step: (b: Build) => unknown): Variant => ({
  build: async (b) => ({ ...text, step: await step(b) }),
});

// A file in the agents' work folder.
const walkFile = (b: Build): string => {
  writeFileSync(join(b.w.srv.workDir, "walk.txt"), "walk");
  return "walk.txt";
};
const ROOM_SCHEDULE: Answer = {
  status: 200,
  why: "each member of a schedule's room sees it; its maker changes it",
  callers: ["session", "privileged agent", "api token"],
  shows: true,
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

export const REQUESTS: Record<string, RequestRow> = {
  "agents.spawn": {
    alsoReads: {
      pack: "refused: an agent has no pack here",
      instructionsVersion: "a field of the edit, checked for both",
      autoHandoff: "a field of the edit, checked for both",
      autoHandoffTokens: "a field of the edit, checked for both",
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
  "rooms.swapDesks": { body: () => ({ deskA: 0, deskB: 1 }) },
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
  "browser.setAccess": {
    // A member may share a browser with any member.
    provenBy: {
      "from.members[]": "routes-browser-access-asks.test.ts",
      "access.members[]": "routes-browser-access-asks.test.ts",
    },
    blank: ["from.members[]", "access.members[]"],

    theirs: {
      "from.members[]": {
        status: 409,
        why: "a member may share a browser with any member",
      },
      "access.members[]": {
        status: [409, 422],
        why: "a member may share a browser with any member",
      },
    },
    malformed: {
      "from.members[]": {
        status: 409,
        why: "compared with the browser's own list",
      },
    },
    own: {
      any: { status: 409, why: "the browser is not connected in a test" },
    },

    body: (b) => ({
      from: { agents: "mine", members: [b.bob.userId], openTabs: true },
      access: { agents: "mine", members: [b.bob.userId], openTabs: true },
    }),
  },
  "whatsappRoutes.update": {
    theirs: { agentId: { status: 400, why: "the agent of another member" } },

    body: async (b) => ({ agentId: await b.make("agent") }),
  },
  "whatsappRoutes.create": {
    theirs: { agentId: { status: 400, why: "the agent of another member" } },

    body: async (b) => ({
      phone: `+44 7700 9${fresh("0").replace("0-", "").padStart(5, "1")}`,
      name: "walk",
      agentId: await b.make("agent"),
    }),
  },
  "messaging.reply": {
    alsoReads: { member: "refused", room: "refused" },
    body: () => text,
  },
  "telegramRoutes.create": {
    theirs: { agentId: { status: 400, why: "the agent of another member" } },

    body: async (b) => ({
      chat: fresh("70").replace("-", ""),
      name: "walk",
      agentId: await b.make("agent"),
    }),
  },
  "telegramRoutes.update": {
    theirs: { agentId: { status: 400, why: "the agent of another member" } },

    body: async (b) => ({ agentId: await b.make("agent") }),
  },
  "discordRoutes.create": {
    provenBy: {
      botId: "../discord/routes.test.ts",
      agentId: "../discord/routes.test.ts",
    },
    theirs: {
      botId: { status: 400, why: "no bot of Bob's" },
      agentId: { status: 400, why: "the agent of another member" },
    },
    own: { any: { status: 400, why: "the bot has no connection in a test" } },

    body: async (b) => ({
      botId: await b.make("discordBot"),
      guildId: "1200000000000000001",
      scope: "server",
      targetId: "1200000000000000001",
      name: "walk",
      agentId: await b.make("agent"),
    }),
  },
  "discordRoutes.update": {
    theirs: { agentId: { status: 400, why: "the agent of another member" } },

    body: async (b) => ({ agentId: await b.make("agent") }),
  },
  "userEnv.replace": { body: () => ({ values: { WALK: "x" } }) },
  "userEnv.set": {
    reopen: true,

    malformed: {
      name: { status: 204, why: "a long name is a name", keeps: true },
    },

    theirs: {
      name: {
        status: 204,
        why: "a variable of Bob's own with the same name",
        keeps: true,
      },
    },
    body: () => ({ value: "x" }),
  },
  "secrets.create": {
    copies: { "the body": NO_OTHER_NAME },
    theirs: { "apps[]": { status: 400, why: "an app of no use to Bob" } },
    own: {
      "privileged agent": {
        status: 403,
        why: "only a member gives a secret to an app",
      },
    },

    body: async (b) => ({
      name: fresh("WALK").replace("-", "_"),
      value: "bob-value",
      hosts: ["example.com"],
      form: { kind: "authorization" },
      apps: [await b.make("app")],
    }),
  },
  "secrets.rotate": { body: () => ({ value: "bob-value-2" }) },
  "secrets.update": {
    copies: { "the body": NO_OTHER_NAME },
    theirs: { "apps[]": { status: 400, why: "an app of no use to Bob" } },
    own: {
      "privileged agent": {
        status: 403,
        why: "only a member gives a secret to an app",
      },
    },
    body: async (b) => ({ apps: [await b.make("app")] }),
  },
  "mcpServers.create": {
    copies: { "the body": NO_OTHER_NAME },
    theirs: {
      secret: { status: 422, why: "no secret of Bob's has this name" },
    },

    body: async (b) => ({
      name: fresh("walk-mcp"),
      url: "https://mcp.example.com/mcp",
      secret: await b.make("secret"),
    }),
  },
  "mcpServers.update": {
    copies: { "the body": NO_OTHER_NAME },
    theirs: {
      secret: { status: 422, why: "no secret of Bob's has this name" },
    },
    body: async (b) => ({ secret: await b.make("secret") }),
  },
  "mcpServers.signIn": {
    // The ask is not read: its id is the page the caller's browser returns to.
    theirs: { askId: { status: 409, why: "the server has no sign-in" } },
    own: { any: { status: 409, why: "the server has no sign-in" } },
    provenBy: { askId: "routes-mcp-sign-in-ask.test.ts" },
    body: async (b) => ({ askId: await b.make("ask") }),
  },
  "mcpOAuth.callback": { query: () => ({ state: "walk", code: "walk" }) },
  "providerAccounts.start": { body: () => ({ scope: "personal" }) },
  "providerAccounts.callback": {
    body: () => ({ scope: "personal", code: "walk" }),
  },
  "providerAccounts.setApiKey": {
    body: () => ({ scope: "personal", key: "walk-key" }),
  },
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
  "voice.speak": { body: () => text },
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
  "companyAccount.connect": {
    alsoReads: Object.fromEntries(
      ["client_id", "request_uri", "request", "response_type"].map((name) => [
        name,
        "a part of the provider's address, which the office builds",
      ]),
    ),
  },
  "companyAccount.confirm": {
    body: async (b) => ({ offer: await b.make("companyOffer") }),
    theirs: {
      offer: {
        status: 409,
        why: "only the account that waits in the caller's own session is connected",
      },
    },
    // A connected member has no sign-in links.
    reopen: true,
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
  "backends.listModels": {
    params: () => ({ agentType: "claude" }),
    body: (b) => ({ cwd: b.w.srv.workDir }),
  },
  "agentReference.get": { params: () => ({ topic: "tasks" }) },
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
  "discord.disconnect": {
    provenBy: { botId: "../discord/supervisor.test.ts" },
    own: { any: { status: 404, why: "the bot has no connection in a test" } },
  },
  "discord.guilds": {
    provenBy: { botId: "../discord/supervisor.test.ts" },
    own: { any: { status: 404, why: "the bot has no connection in a test" } },
  },
  "browser.reload": {
    own: {
      any: { status: 409, why: "the browser is not connected in a test" },
    },
  },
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
  "users.delete": {
    reopen: true,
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
  "pager.ack": {
    own: {
      agent: { status: 404, why: "only a member answers a page" },
      "privileged agent": { status: 404, why: "only a member answers a page" },
      app: { status: 404, why: "only a member answers a page" },
    },
  },
  "sessions.logout": {
    reopen: true,
  },
  "computer.download": { skip: "builds the companion program" },
  "computer.downloadMac": { skip: "builds the companion program" },
  "pager.resolve": {
    own: { app: { status: 404, why: "an app closes only its own pages" } },
  },
  "browser.revoke": {
    reopen: true,
  },
  "whatsapp.unlink": {
    reopen: true,
  },
  "telegram.disconnect": {
    reopen: true,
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

// The routes that no caller of a plain member passes: an owner's.
export const OWNER_ONLY: readonly string[] = [
  "agents.setManager",
  "apiTokens.adminList",
  "apiTokens.adminRevoke",
  "apps.publish",
  "audit.list",
  "companyAccount.remove",
  "companySignIn.get",
  "companySignIn.paused",
  "companySignIn.set",
  "companySignIn.setEnabled",
  "companySignIn.startEmpty",
  "companySignIn.test",
  "cron.readInstructions",
  "cron.setInstructions",
  "emailSignIn.get",
  "emailSignIn.set",
  "githubSync.delete",
  "githubSync.get",
  "githubSync.set",
  "invites.extend",
  "invites.mint",
  "invites.mintRecovery",
  "mailSettings.get",
  "mailSettings.remove",
  "mailSettings.set",
  "mailSettings.test",
  "memberConnections.list",
  "memberEmail.remove",
  "memberEmail.sendSignInLink",
  "memberEmail.set",
  "memberProviderAccounts.callback",
  "memberProviderAccounts.cancel",
  "memberProviderAccounts.disconnect",
  "memberProviderAccounts.list",
  "memberProviderAccounts.refresh",
  "memberProviderAccounts.removeApiKey",
  "memberProviderAccounts.removeCloud",
  "memberProviderAccounts.setApiKey",
  "memberProviderAccounts.setCloud",
  "memberProviderAccounts.start",
  "office.cancelMove",
  "office.cancelMoveIn",
  "office.checkForRelease",
  "office.copyMoveInLive",
  "office.downloadExport",
  "office.enterprise.check",
  "office.enterprise.get",
  "office.enterprise.setEnabled",
  "office.enterprise.setSecret",
  "office.exportStatus",
  "office.finishMoveIn",
  "office.getAccess",
  "office.getMemberUsageStatus",
  "office.getMove",
  "office.getMoveIn",
  "office.getSettings",
  "office.lockMoveIn",
  "office.lockdown",
  "office.mintMoveCode",
  "office.readInstructions",
  "office.rerunMoveInPreflight",
  "office.restart",
  "office.retryMoveIn",
  "office.setAccess",
  "office.setInstructions",
  "office.setSettings",
  "office.startExport",
  "office.startMoveIn",
  "office.triggerUpdate",
  "office.updateInfo",
  "officeEnv.get",
  "officeEnv.remove",
  "officeEnv.replace",
  "officeEnv.set",
  "officeMcpServers.create",
  "officeMcpServers.delete",
  "officeMcpServers.signIn",
  "officeMcpServers.test",
  "officeMcpServers.update",
  "officeSecrets.create",
  "officeSecrets.delete",
  "officeSecrets.reissue",
  "officeSecrets.reveal",
  "officeSecrets.rotate",
  "officeSecrets.test",
  "officeSecrets.update",
  "officeVoice.update",
  "storage.compress",
  "storage.prune",
  "storage.setRetention",
  "sudoRequests.decline",
  "sudoRequests.run",
  "system.setBackupSettings",
  "tasks.restore",
  "terminalRecordings.get",
  "terminalRecordings.list",
  "unknownEmailCards.get",
  "userEnv.names",
  "users.create",
  "users.osUser.get",
  "users.osUser.run",
  "users.purge",
  "users.readPinned",
  "users.removedList",
  "users.restore",
  "users.setAccess",
  "users.setPinned",
];

// The public routes that take an id or a token. The executor does not run
// them; each has its own test.
export const PUBLIC_WITH_ID: Record<string, string> = {
  "auth.invitePage": "auth-wall.test.ts",
  "move.preflightStatus": "../office-move-routes.test.ts",
  "hooks.deliver": "routes-webhooks-rest.test.ts",
};

// The groups of routes (the first part of an opId) that each walk file takes.
// routes-request-ids-members.test.ts takes every other group, a new one too.
export const WALK_GROUPS = {
  agents: ["agents", "chatFiles", "agentReference", "agentConnections"],
  chats: [
    "asks",
    "membersChat",
    "roomChat",
    "memberDms",
    "floors",
    "rooms",
    "view",
    "browser",
    "computer",
    "secretRequests",
    "sudoRequests",
  ],
  connections: [
    "whatsapp",
    "whatsappRoutes",
    "messaging",
    "telegram",
    "telegramRoutes",
    "discord",
    "discordRoutes",
    "userEnv",
    "officeEnv",
    "secrets",
    "officeSecrets",
    "mcpServers",
    "officeMcpServers",
    "mcpOAuth",
    "integrationChanges",
    "connections",
    "memberConnections",
    "providerAccounts",
    "memberProviderAccounts",
    "openCode",
    "accountUsage",
    "githubSync",
  ],
  apps: ["apps", "webhooks", "cron", "memory", "skills"],
} as const satisfies Record<string, readonly string[]>;
