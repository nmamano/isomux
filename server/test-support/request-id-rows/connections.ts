// The rows of the outside services: browsers, computers, messaging apps, MCP
// servers, secrets and provider accounts.
import { fresh } from "../request-id-world.ts";
import { type RequestRow, text } from "./row.ts";

const NO_OTHER_NAME =
  "refused before the copy when it has a name that the request type does not";
// The walk's agent has a WhatsApp route; a change on the other apps is in
// ../messaging/changes.test.ts.
const WHATSAPP_ROUTE = {
  status: 400,
  why: "WhatsApp changes no message and passes none on; the route is read first",
};

export const CONNECTION_ROWS: Record<string, RequestRow> = {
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
  "messaging.edit": {
    own: {
      agent: WHATSAPP_ROUTE,
      "privileged agent": WHATSAPP_ROUTE,
    },
    body: () => text,
  },
  "messaging.delete": {
    own: {
      agent: WHATSAPP_ROUTE,
      "privileged agent": WHATSAPP_ROUTE,
    },
  },
  // The walk's route is a WhatsApp one; server/gmail/pass-on.test.ts has the
  // ids of a Gmail one.
  "messaging.passOn": {
    own: {
      agent: WHATSAPP_ROUTE,
      "privileged agent": WHATSAPP_ROUTE,
    },
    theirs: { agentId: WHATSAPP_ROUTE },
    provenBy: { agentId: "../gmail/pass-on.test.ts" },
    body: async (b) => ({ messageId: "19b1", agentId: await b.make("agent") }),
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
  "gmailRoutes.create": {
    theirs: {
      agentId: { status: 400, why: "the agent of another member" },
      "passTo[]": { status: 400, why: "the agent of another member" },
    },

    // The route that is there already comes with a mailbox.
    body: async (b) => {
      await b.make("gmailRoute");
      return {
        name: "walk",
        agentId: await b.make("agent"),
        match: { kind: "sender", value: `${fresh("walk")}.example` },
        passTo: [await b.make("agent")],
      };
    },
  },
  "gmailRoutes.update": {
    theirs: {
      agentId: { status: 400, why: "the agent of another member" },
      "passTo[]": { status: 400, why: "the agent of another member" },
    },

    body: async (b) => ({
      agentId: await b.make("agent"),
      passTo: [await b.make("agent")],
    }),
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
  "gmail.callback": { query: () => ({ state: "walk", error: "walk" }) },
  "providerAccounts.start": { body: () => ({ scope: "personal" }) },
  "providerAccounts.callback": {
    body: () => ({ scope: "personal", code: "walk" }),
  },
  "providerAccounts.setApiKey": {
    body: () => ({ scope: "personal", key: "walk-key" }),
  },
  "voice.speak": { body: () => text },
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
  "backends.listModels": {
    params: () => ({ agentType: "claude" }),
    body: (b) => ({ cwd: b.w.srv.workDir }),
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
  "copySetup.skip": {
    body: async (b) => ({ id: await b.make("copyRow") }),
  },
  "computer.download": { skip: "builds the companion program" },
  "computer.downloadMac": { skip: "builds the companion program" },
  "browser.revoke": {
    reopen: true,
  },
  "whatsapp.unlink": {
    reopen: true,
  },
  "telegram.disconnect": {
    reopen: true,
  },
  "gmail.disconnect": {
    reopen: true,
  },
};
