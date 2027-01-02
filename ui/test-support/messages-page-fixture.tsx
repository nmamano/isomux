// The Messages tab of Integrations (ui/integrations/MessagesPage.tsx) over a
// live reducer and a fake API that answers for WhatsApp, Discord, Telegram,
// Gmail and the message log. A test loads it with `await import(...)` after
// setUpDomTestFile(), as language-fixture.tsx says.

import { act, fireEvent, render } from "@testing-library/react";
import { ApiError, setApiShim } from "../api.ts";
import { LanguageProvider } from "../i18n.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";
import { MessagesPage } from "../integrations/MessagesPage.tsx";
import { DispatchCtx, StateCtx, reducer, type AppState } from "../store.tsx";
import type {
  MessageLogItem,
  MessageLogPage,
  MessageSourcesResult,
} from "../../shared/message-log.ts";
import type {
  DiscordBot,
  DiscordGuildSeen,
  DiscordRoute,
} from "../../shared/discord.ts";
import type {
  GmailLabel,
  GmailRoute,
  GmailRouteUpdateReq,
  GmailSetup,
  GmailSignInError,
  GmailSignInReq,
  GmailStatus,
} from "../../shared/gmail.ts";
import type {
  TelegramBot,
  TelegramChatSeen,
  TelegramRoute,
} from "../../shared/telegram.ts";
import type { AgentInfo } from "../../shared/types.ts";
import type {
  WhatsAppChatSeen,
  WhatsAppRoute,
  WhatsAppStatus,
} from "../../shared/whatsapp.ts";
import {
  asMember,
  selfUserRecord,
  stateWithSelfUser,
} from "./language-fixture.tsx";

type Action = Parameters<typeof reducer>[1];

export const DC = "1100000000000000001";
export const TG = "555000111";
export const GUILD = "1200000000000000001";
export const CHANNEL = "1300000000000000002";
export const WA_ID = "whatsapp";
export const DC_ID = `discord:${DC}`;
export const TG_ID = `telegram:${TG}`;

export const agent = (id: string, over: Partial<AgentInfo> = {}): AgentInfo =>
  ({
    id,
    name: `Agent ${id}`,
    userId: "u1",
    access: "office",
    state: "idle",
    ...over,
  }) as unknown as AgentInfo;

export const LINKED: Extract<WhatsAppStatus, { state: "linked" }> = {
  state: "linked",
  phone: "447700900111",
  linkedAt: 1,
  connected: true,
};
export const dcBot = (
  status: DiscordBot["status"] = { state: "connected" },
): DiscordBot => ({ id: DC, name: "Office Bot", addedAt: 1, status });
export const tgBot = (
  status: TelegramBot["status"] = { state: "connected" },
): TelegramBot => ({
  id: TG,
  username: "office_bot",
  name: "Office",
  addedAt: 1,
  status,
});
export const waRow = (over: Partial<WhatsAppRoute> = {}): WhatsAppRoute => ({
  id: "r_1",
  chat: "447700900123@s.whatsapp.net",
  group: false,
  name: "Mom",
  agentId: "a1",
  createdAt: 1,
  ...over,
});
export const dcRoute = (over: Partial<DiscordRoute> = {}): DiscordRoute => ({
  id: "d_1",
  botId: DC,
  guildId: GUILD,
  scope: "channel",
  targetId: CHANNEL,
  name: "general",
  agentId: "a1",
  trigger: "mention",
  replyMode: "ask",
  createdAt: 1,
  ...over,
});
export const tgRoute = (over: Partial<TelegramRoute> = {}): TelegramRoute => ({
  id: "t_1",
  chat: "-1001234567890",
  name: "Family",
  agentId: "a1",
  createdAt: 1,
  replyMode: "ask",
  ...over,
});
export const mailbox = (over: Partial<GmailStatus> = {}): GmailStatus => ({
  address: "me@example.com",
  connectedAt: 1,
  keyType: "web",
  canSend: false,
  canDraft: false,
  status: { state: "connected" },
  others: 0,
  ...over,
});
export const gmRoute = (over: Partial<GmailRoute> = {}): GmailRoute => ({
  id: "g_1",
  name: "Primary",
  agentId: "a1",
  match: { kind: "tab", tab: "primary" },
  createdAt: 1,
  ...over,
});
// Google's sign-in, as POST /api/gmail/sign-in gives it.
export const GOOGLE_SIGN_IN =
  "https://accounts.google.com/o/oauth2/v2/auth?s=1";
// The agent that POST /api/agents makes. The store hears of it only by a push.
export const MADE_AGENT = "a-made";
export const logItem = (
  id: number,
  over: Partial<MessageLogItem> = {},
): MessageLogItem => ({
  id,
  source: TG_ID,
  app: "telegram",
  chat: "Family",
  routeId: "t_1",
  at: 1_700_000_000_000 + id,
  messageId: String(id),
  agentId: "a1",
  agentName: "Agent a1",
  result: "delivered",
  ...over,
});

const noSources = (): MessageSourcesResult => ({
  paused: false,
  sources: [],
  agents: [],
  lost: { refused: 0, unreadable: 0 },
});

// What the server holds and answers. A test changes it at any time.
export interface FakeOffice {
  whatsapp: WhatsAppStatus;
  waRows: WhatsAppRoute[];
  waChats: WhatsAppChatSeen[];
  bots: DiscordBot[];
  dcRoutes: DiscordRoute[];
  guilds: DiscordGuildSeen[];
  telegram: TelegramBot | null;
  tgRoutes: TelegramRoute[];
  tgChats: TelegramChatSeen[];
  gmail: GmailStatus | null;
  gmRoutes: GmailRoute[];
  gmLabels: GmailLabel[];
  gmSetup: GmailSetup;
  // The next sign-in that ends here gets the permission that it is for.
  gmGives: boolean;
  sources: MessageSourcesResult;
  // The answer to one read of the log.
  log: (query: URLSearchParams) => MessageLogPage | Promise<MessageLogPage>;
  // Runs before a request is answered: a throw refuses it, and a promise holds
  // it. The answer is what the office holds when the request came.
  before: (method: string, path: string) => void | Promise<void>;
  calls: { method: string; path: string; body: unknown }[];
}

export function fakeOffice(over: Partial<FakeOffice> = {}): FakeOffice {
  const o: FakeOffice = {
    whatsapp: { state: "unlinked" },
    waRows: [],
    waChats: [],
    bots: [],
    dcRoutes: [],
    guilds: [
      {
        id: GUILD,
        name: "Isomux",
        channels: [
          { id: CHANNEL, name: "general", kind: "text", parentId: null },
          {
            id: "1300000000000000003",
            name: "random",
            kind: "text",
            parentId: null,
          },
        ],
      },
    ],
    telegram: null,
    tgRoutes: [],
    tgChats: [],
    gmail: null,
    gmRoutes: [],
    gmLabels: [],
    gmSetup: {
      redirectUri: "https://office.example.com/api/gmail/callback",
      rooms: { r1: ["u1", "u2"], r2: ["u1"] },
    },
    gmGives: false,
    sources: noSources(),
    log: () => ({ items: [], nextBefore: null }),
    before: () => {},
    calls: [],
    ...over,
  };
  const lists = {
    whatsapp: "waRows",
    discord: "dcRoutes",
    telegram: "tgRoutes",
    gmail: "gmRoutes",
  } as const;
  function answer(method: string, path: string, body: unknown): unknown {
    const url = new URL(path, "http://office");
    const [, , app, kind, id] = url.pathname.split("/");
    if (method === "GET")
      switch (url.pathname) {
        case "/api/whatsapp":
          return o.whatsapp;
        case "/api/whatsapp/chats":
          return o.waChats;
        case "/api/discord":
          return o.bots;
        case `/api/discord/bots/${DC}/guilds`:
          return o.guilds;
        case "/api/telegram":
          return o.telegram;
        case "/api/telegram/chats":
          return o.tgChats;
        case "/api/gmail":
          return o.gmail;
        case "/api/gmail/setup":
          return o.gmSetup;
        case "/api/gmail/labels":
          return o.gmLabels;
        case "/api/messages/sources":
          return o.sources;
        case "/api/messages/log":
          return o.log(url.searchParams);
      }
    switch (`${method} ${url.pathname}`) {
      case "POST /api/gmail/sign-in":
        return { url: GOOGLE_SIGN_IN, redirectUri: o.gmSetup.redirectUri };
      case "POST /api/gmail/sign-in/finish": {
        const begun = o.calls.findLast((c) => c.path === "/api/gmail/sign-in")
          ?.body as GmailSignInReq | undefined;
        const { mode, routeId } = begun?.replies ?? {};
        o.gmail = mailbox({
          keyType: "desktop",
          canSend: o.gmGives && mode === "ask",
          canDraft: o.gmGives && mode === "draft",
        });
        if (o.gmGives && mode)
          o.gmRoutes = o.gmRoutes.map((r) =>
            r.id === routeId ? { ...r, replyMode: mode } : r,
          );
        return o.gmail;
      }
      case "DELETE /api/gmail":
        o.gmail = null;
        o.gmRoutes = [];
        return undefined;
      case "POST /api/agents":
        return { agent: agent(MADE_AGENT, body as Partial<AgentInfo>) };
    }
    if (kind === "routes" && app in lists) {
      const key = lists[app as keyof typeof lists];
      const rows = o[key] as { id: string }[];
      const put = (next: { id: string }[]) => {
        (o as unknown as Record<string, unknown>)[key] = next;
      };
      if (method === "GET" && !id) return rows;
      // As the server: a route gets a mode only with its permission.
      const mode =
        app === "gmail"
          ? (body as GmailRouteUpdateReq | undefined)?.replyMode
          : undefined;
      if (
        ((mode === "ask" && !o.gmail?.canSend) ||
          (mode === "draft" && !o.gmail?.canDraft)) &&
        o.gmRoutes.find((r) => r.id === id)?.replyMode !== mode
      )
        throw new ApiError(409, "gmail_no_permission", "no");
      if (method === "POST" && !id) {
        const made = {
          id: `new_${app}${rows.length || ""}`,
          createdAt: 2,
          ...(body as object),
        };
        put([...rows, made]);
        return made;
      }
      if (method === "PATCH") {
        put(rows.map((r) => (r.id === id ? { ...r, ...(body as object) } : r)));
        return (o[key] as { id: string }[]).find((r) => r.id === id);
      }
      if (method === "DELETE") {
        put(rows.filter((r) => r.id !== id));
        return undefined;
      }
    }
    throw new Error(`unexpected ${method} ${path}`);
  }
  setApiShim(async (method, path, body) => {
    o.calls.push({ method, path, body });
    const held = o.before(method, path);
    if (held) {
      const early = answer(method, path, body);
      await held;
      return early;
    }
    return answer(method, path, body);
  });
  return o;
}

export const refused = () => new ApiError(500, "internal", "refused");

export async function settle(): Promise<void> {
  await act(async () => {});
}

// The self user as a member who may only read the environment area.
export function readOnlyMember(): Partial<AppState> {
  const member = asMember("read");
  const record = { ...selfUserRecord(null), ...member.record };
  return {
    ...member.state,
    users: new Map([[record.name.toLowerCase(), record]]),
  };
}

export async function showMessages(
  over: Partial<AppState> = {},
  gmailSignIn: "ok" | GmailSignInError | null = null,
) {
  let state = stateWithSelfUser(null, { agents: [agent("a1")], ...over });
  const actions: Action[] = [];
  const links: unknown[] = [];
  const tree = () => (
    <StateCtx.Provider value={state}>
      <DispatchCtx.Provider
        value={(action) => {
          actions.push(action);
          state = reducer(state, action);
          view.rerender(tree());
        }}
      >
        <LanguageProvider>
          <OfficeLinkOpener.Provider value={(link) => void links.push(link)}>
            <MessagesPage gmailSignIn={gmailSignIn} />
          </OfficeLinkOpener.Provider>
        </LanguageProvider>
      </DispatchCtx.Provider>
    </StateCtx.Provider>
  );
  const view = render(tree());
  await settle();
  const set = async (next: Partial<AppState>) => {
    await act(async () => {
      state = { ...state, ...next };
      view.rerender(tree());
    });
    await settle();
  };
  // A push of the server, as the socket dispatches it.
  const push = async (action: Action) => {
    await act(async () => {
      state = reducer(state, action);
      view.rerender(tree());
    });
    await settle();
  };
  const q = (selector: string) => view.container.querySelector(selector);
  const all = (selector: string) => [
    ...view.container.querySelectorAll(selector),
  ];
  const at = (selector: string): HTMLElement => {
    const el = q(selector);
    if (!(el instanceof HTMLElement)) throw new Error(`no ${selector}`);
    return el;
  };
  const click = async (selector: string) => {
    const el = at(selector);
    await act(async () => {
      fireEvent.click(el);
    });
    await settle();
  };
  const change = async (selector: string, value: string) => {
    const el = at(selector);
    await act(async () => {
      fireEvent.change(el, { target: { value } });
    });
    await settle();
  };
  // Never the elements themselves: bun prints them whole on a miss.
  const count = (selector: string) => all(selector).length;
  // The one value of an attribute on each match, in the order of the page.
  const values = (selector: string, attribute: string) =>
    all(selector).map((el) => el.getAttribute(attribute));
  return {
    view,
    set,
    push,
    q,
    all,
    count,
    at,
    click,
    change,
    values,
    actions,
    links,
  };
}
export type ShownMessages = Awaited<ReturnType<typeof showMessages>>;
