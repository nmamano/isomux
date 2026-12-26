// The demo's Integrations page: messaging apps, voice, browser, connections.
import browserExtensionManifest from "../../browser-extension/manifest.json";
import { CHROME_WEB_STORE_URL } from "../../shared/browser-extension-protocol.ts";
import type {
  MemberVoiceReq,
  OfficeVoiceReq,
} from "../../shared/contract-shapes.ts";
import {
  DEMO_VOICE_KEYS,
  demoMemberVoice,
  demoOfficeVoice,
  setDemoOfficeVoice,
  withDemoVoice,
} from "../demo-voice.ts";
import { shimEmit } from "../ws.ts";
import { demoMcpServerRows } from "../demo-mcp-servers.ts";
import { ApiError } from "../api.ts";
import {
  discordInviteUrl,
  type DiscordBotListed,
  type DiscordGuildSeen,
  type DiscordRoute,
  type DiscordRouteCreateReq,
  type DiscordRouteUpdateReq,
} from "../../shared/discord.ts";
import type {
  TelegramBot,
  TelegramChatSeen,
  TelegramRoute,
  TelegramRouteCreateReq,
} from "../../shared/telegram.ts";
import { demoMemberSignedIn } from "./providers.ts";
import {
  DEMO_USERNAME,
  type DemoCall,
  NO_ROUTE,
  sessionContext,
  users,
} from "./state.ts";
import {
  demoEnvNotes,
  demoManagedEnv,
  demoManagedOfficeEnv,
} from "./variables.ts";

// The visitor's Discord bot (task 386ec4d6), for the Integrations Discord
// card. Discord never answers in the demo: the bot shows connected and
// nothing posts.
const DEMO_DC_BOT = "1100000000000000777";
const DEMO_DC_GUILD = "1200000000000000777";
export const demoDiscordBots: DiscordBotListed[] = [
  {
    id: DEMO_DC_BOT,
    name: "AntiFeed Bot",
    addedAt: Date.now() - 14 * 24 * 60 * 60_000,
    status: { state: "connected" },
    inviteUrl: discordInviteUrl(DEMO_DC_BOT),
  },
];
const demoDiscordGuilds: DiscordGuildSeen[] = [
  {
    id: DEMO_DC_GUILD,
    name: "AntiFeed Community",
    channels: [
      {
        id: "1300000000000000771",
        name: "Support",
        kind: "category",
        parentId: null,
      },
      {
        id: "1300000000000000772",
        name: "help",
        kind: "text",
        parentId: "1300000000000000771",
      },
      {
        id: "1300000000000000773",
        name: "bug-reports",
        kind: "text",
        parentId: "1300000000000000771",
      },
      {
        id: "1300000000000000774",
        name: "general",
        kind: "text",
        parentId: null,
      },
      {
        id: "1300000000000000775",
        name: "feature-requests",
        kind: "forum",
        parentId: null,
      },
    ],
  },
];
export let demoDiscordRoutes: DiscordRoute[] = [
  {
    id: "d_demo0001",
    botId: DEMO_DC_BOT,
    guildId: DEMO_DC_GUILD,
    scope: "channel",
    targetId: "1300000000000000773",
    name: "Bug reports",
    agentId: "demo-dev-curator",
    trigger: "mention",
    replyMode: "ask",
    createdAt: Date.now() - 7 * 24 * 60 * 60_000,
  },
];

// The visitor's Telegram bot (task efd4f9dd), for the Integrations Telegram
// card. Telegram never answers in the demo: the bot shows connected and
// nothing is sent.
const demoTelegramBot: TelegramBot = {
  id: "7000000777",
  username: "antifeed_office_bot",
  name: "AntiFeed Bot",
  addedAt: Date.now() - 10 * 24 * 60 * 60_000,
  status: { state: "connected" },
};
const demoTelegramChats: TelegramChatSeen[] = [
  {
    chat: "-1001000000777",
    type: "supergroup",
    title: "AntiFeed Beta Testers",
    lastAt: Date.now() - 2 * 60 * 60_000,
  },
  {
    chat: "700000123",
    type: "private",
    title: "Sam Rivera",
    lastAt: Date.now() - 26 * 60 * 60_000,
  },
];
export let demoTelegramRoutes: TelegramRoute[] = [
  {
    id: "t_demo0001",
    chat: "-1001000000777",
    name: "Beta testers",
    agentId: "demo-dev-curator",
    replyMode: "ask",
    createdAt: Date.now() - 6 * 24 * 60 * 60_000,
  },
];

// A demo route with an Integrations update applied: false and "" clear.
function demoDiscordRouteUpdated(
  route: DiscordRoute,
  req: DiscordRouteUpdateReq,
): DiscordRoute {
  const next: DiscordRoute = { ...route };
  if (req.name !== undefined) next.name = req.name;
  if (req.agentId !== undefined) next.agentId = req.agentId;
  if (req.trigger !== undefined) next.trigger = req.trigger;
  if (req.replyMode !== undefined) next.replyMode = req.replyMode;
  if (req.prefix !== undefined) {
    if (req.prefix.trim()) next.prefix = req.prefix.trim();
    else delete next.prefix;
  }
  if (req.includeBots !== undefined) {
    if (req.includeBots) next.includeBots = true;
    else delete next.includeBots;
  }
  if (req.react !== undefined) {
    if (req.react) next.react = true;
    else delete next.react;
  }
  return next;
}

export function integrationRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    // The Computer Use tab: the demo has no paired computer.
    case "GET /api/me/computer":
      return { computers: [] };
    // The Voice tab: the demo has no voice key.
    case "GET /api/voice":
      return DEMO_VOICE_KEYS;
    case "GET /api/office/voice":
      return demoOfficeVoice();
    case "PATCH /api/office/voice":
      setDemoOfficeVoice(body as OfficeVoiceReq);
      return undefined;
    // The WhatsApp card of the Messaging tab: the demo has no phone to link.
    case "GET /api/whatsapp":
      return { state: "unlinked" };
    // Linking starts and waits: no phone answers in the demo.
    case "POST /api/whatsapp/link":
      return { state: "linking", method: "qr" };
    case "DELETE /api/whatsapp":
      return undefined;
    // The Discord card: one demo bot
    // (demoDiscordBots). Discord cannot check a token from the demo.
    case "GET /api/discord":
      return [...demoDiscordBots];
    case "GET /api/discord/routes":
      return [...demoDiscordRoutes];
    case "POST /api/discord/bots":
      throw new ApiError(400, "check_failed", "no Discord in the demo");
    case "POST /api/discord/routes": {
      const req = (body ?? {}) as DiscordRouteCreateReq;
      const next: DiscordRoute = {
        id: `d_demo${String(demoDiscordRoutes.length + 1).padStart(4, "0")}`,
        botId: req.botId,
        guildId: req.guildId,
        scope: req.scope,
        targetId: req.targetId,
        name: req.name,
        agentId: req.agentId,
        trigger: req.trigger ?? "mention",
        replyMode: req.replyMode ?? "ask",
        ...(req.prefix ? { prefix: req.prefix } : {}),
        ...(req.includeBots ? { includeBots: true as const } : {}),
        ...(req.react ? { react: true as const } : {}),
        createdAt: Date.now(),
      };
      demoDiscordRoutes = [...demoDiscordRoutes, next];
      return next;
    }
    // The Telegram card: one demo bot
    // (demoTelegramBot). Telegram cannot check a token from the demo.
    case "GET /api/telegram":
      return { ...demoTelegramBot };
    case "GET /api/telegram/chats":
      return [...demoTelegramChats];
    case "GET /api/telegram/routes":
      return [...demoTelegramRoutes];
    case "POST /api/telegram":
      throw new ApiError(
        400,
        "telegram_check_failed",
        "no Telegram in the demo",
      );
    case "POST /api/telegram/routes": {
      const req = (body ?? {}) as TelegramRouteCreateReq;
      const next: TelegramRoute = {
        id: `t_demo${String(demoTelegramRoutes.length + 1).padStart(4, "0")}`,
        chat: req.chat,
        name: req.name,
        agentId: req.agentId,
        replyMode: req.replyMode ?? "ask",
        ...(req.prefix ? { prefix: req.prefix } : {}),
        createdAt: Date.now(),
      };
      demoTelegramRoutes = [...demoTelegramRoutes, next];
      return next;
    }
    // "Changed for you": nobody changes the visitor's settings in the demo.
    case "GET /api/me/integration-changes":
      return { items: [] };
    // The integrations list: names only, office variables for owners only,
    // as the server builds it. The demo has no claude.ai connectors, so it
    // lists no sign-in or connector rows.
    case "GET /api/me/connections": {
      const selfId = sessionContext?.userId ?? null;
      const owner = sessionContext?.role === "owner";
      const names = (values: Record<string, string>) =>
        Object.keys(values).sort((a, b) => a.localeCompare(b));
      return {
        variables: [
          ...(owner
            ? names(demoManagedOfficeEnv).map((name) => ({
                scope: "office",
                name,
                note: demoEnvNotes.office?.[name] ?? null,
              }))
            : []),
          ...names((selfId && demoManagedEnv[selfId]) || {}).map((name) => ({
            scope: "personal",
            name,
            note: (selfId && demoEnvNotes[selfId]?.[name]) || null,
          })),
        ],
        signIns: [],
        claudeConnectors: [],
        mcpServers: demoMcpServerRows(selfId, owner),
        engineMcpServers: [],
      };
    }
    // OpenCode on the Model providers tab: no free limit met, and the key
    // from the demo variables, personal over office.
    case "GET /api/me/opencode": {
      const selfId = sessionContext?.userId ?? null;
      const key = "OPENCODE_API_KEY";
      return {
        freeLimitAt: null,
        keySource:
          selfId && demoManagedEnv[selfId]?.[key]
            ? "member_variable"
            : demoManagedOfficeEnv[key]
              ? "office_variable"
              : null,
      };
    }
    // The Browser Use tab: the demo has no paired browser.
    case "GET /api/me/browser":
      return {
        paired: false,
        online: false,
        member: { id: sessionContext?.userId ?? "", name: DEMO_USERNAME },
        version: browserExtensionManifest.version,
        browsers: [],
        ...(CHROME_WEB_STORE_URL ? { storeUrl: CHROME_WEB_STORE_URL } : {}),
      };
  }
  // memberVoice.* - a member's voice choices, which an owner sets too (task
  // 7a3b4114). They round-trip on the user record, as prefs.update does.
  const memberVoiceMatch = pathname.match(/^\/api\/users\/([^/]+)\/voice$/);
  if (memberVoiceMatch) {
    const key = decodeURIComponent(memberVoiceMatch[1]).toLowerCase();
    const existing = users.get(key);
    if (!existing) throw new ApiError(404, "not_found", "");
    if (method === "PATCH") {
      const b = (body ?? {}) as MemberVoiceReq;
      const updated = withDemoVoice(existing, b);
      users.set(key, updated);
      shimEmit({ type: "user_updated", user: updated });
      return undefined;
    }
    return demoMemberVoice(existing);
  }
  // memberConnections.list - an owner's read of a member's connections list,
  // sign-in accounts included (task b85f4051): the ones userEnv.names says
  // are signed in, with a made-up account.
  const memberConnectionsMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/connections$/,
  );
  if (memberConnectionsMatch && method === "GET") {
    if (sessionContext?.role !== "owner")
      throw new ApiError(403, "forbidden", "Forbidden");
    const uname = decodeURIComponent(memberConnectionsMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    return {
      variables: Object.keys(demoManagedEnv[existing.id] ?? {})
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({
          scope: "personal",
          name,
          note: demoEnvNotes[existing.id]?.[name] ?? null,
        })),
      signIns: demoMemberSignedIn(existing.name).map((engine) => ({
        scope: "personal",
        engine,
        account: `${existing.name.toLowerCase()}@example.com`,
      })),
      claudeConnectors: [],
      mcpServers: demoMcpServerRows(existing.id, false),
      engineMcpServers: [],
    };
  }
  // The demo bot's servers, and a change to one of its routes from the
  // Integrations Discord card.
  if (
    method === "GET" &&
    pathname === `/api/discord/bots/${DEMO_DC_BOT}/guilds`
  )
    return demoDiscordGuilds;
  // Disconnect: the bot and its routes go, as on the server.
  if (
    method === "DELETE" &&
    pathname === `/api/discord/bots/${DEMO_DC_BOT}` &&
    demoDiscordBots.length > 0
  ) {
    demoDiscordBots.splice(0);
    demoDiscordRoutes = [];
    return undefined;
  }
  const dcRouteMatch = pathname.match(/^\/api\/discord\/routes\/([^/]+)$/);
  if (dcRouteMatch && (method === "PATCH" || method === "DELETE")) {
    const id = decodeURIComponent(dcRouteMatch[1]);
    const current = demoDiscordRoutes.find((r) => r.id === id);
    if (!current) throw new ApiError(404, "not_found", "no such route");
    if (method === "DELETE") {
      demoDiscordRoutes = demoDiscordRoutes.filter((r) => r.id !== id);
      return undefined;
    }
    const next = demoDiscordRouteUpdated(current, body ?? {});
    demoDiscordRoutes = demoDiscordRoutes.map((r) => (r.id === id ? next : r));
    return next;
  }
  const tgRouteMatch = pathname.match(/^\/api\/telegram\/routes\/([^/]+)$/);
  if (tgRouteMatch && (method === "PATCH" || method === "DELETE")) {
    const id = decodeURIComponent(tgRouteMatch[1]);
    const current = demoTelegramRoutes.find((r) => r.id === id);
    if (!current) throw new ApiError(404, "not_found", "no such route");
    if (method === "DELETE") {
      demoTelegramRoutes = demoTelegramRoutes.filter((r) => r.id !== id);
      return undefined;
    }
    const b = (body ?? {}) as Partial<TelegramRoute>;
    const next: TelegramRoute = {
      ...current,
      ...(typeof b.name === "string" ? { name: b.name } : {}),
      ...(typeof b.agentId === "string" ? { agentId: b.agentId } : {}),
      ...(b.replyMode ? { replyMode: b.replyMode } : {}),
    };
    if (typeof b.prefix === "string") {
      if (b.prefix) next.prefix = b.prefix;
      else delete next.prefix;
    }
    demoTelegramRoutes = demoTelegramRoutes.map((r) =>
      r.id === id ? next : r,
    );
    return next;
  }
  return NO_ROUTE;
}
