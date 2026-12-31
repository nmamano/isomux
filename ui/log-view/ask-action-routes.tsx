// The outside-channel route cards of an ask action (AskActionBlock.tsx).
//
// Task 0b53ff37: one of the member's WhatsApp chats routed to an agent
// (whatsapp-route). The agent names the chat by a part of its name; the
// member picks one of their chats that match, and Apply sends it.
// Task 386ec4d6: one place of the member's Discord bots routed to an agent
// (discord-route), the same way: the member picks one of the channels,
// categories and servers whose name matches.
// Task efd4f9dd: one chat of the member's Telegram bot routed to an agent
// (telegram-route), the same way: the member picks one of the chats the bot
// has seen whose title matches.
// Task 2ff2729f: some settings of one existing route of the member, in
// any app (messaging-route), read from the same held route data.
// Task e45ae707: one route deleted (messaging-route-delete), and an app or
// one Discord bot disconnected with its routes (messaging-disconnect).
import { useState, type ReactNode } from "react";
import { useAppState } from "../store.tsx";
import type { ActionStepRequest } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { Data, nameValues } from "../components/Data.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { noTranslate } from "../no-translate.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import {
  chatNameMatches,
  whatsappChatMatches,
  whatsappPhoneChat,
  type WhatsAppChatSeen,
  type WhatsAppRoute,
} from "../../shared/whatsapp.ts";
import {
  discordPlacesMatching,
  type DiscordPlace,
  type DiscordRoute as DiscordRouteWire,
  type DiscordRouteTrigger,
} from "../../shared/discord.ts";
import type { TelegramRoute as TelegramRouteWire } from "../../shared/telegram.ts";
import { messagingRight, type MessagingRight } from "../../shared/messaging.ts";
import { RIGHT_LABEL } from "../messaging-rights.ts";
import {
  readsRouteApp,
  useDiscordRouteData,
  useTelegramRouteData,
  useWhatsAppRouteData,
} from "../route-ask-data.ts";
import { otherMemberLine } from "./ask-action-sign-in.tsx";
import {
  actionTextStyles,
  memberById,
  type ActionView,
  type Row,
  type Step,
  type Value,
} from "./ask-action-view.ts";

export type RouteStep = Step<
  | "whatsapp-route"
  | "discord-route"
  | "telegram-route"
  | "messaging-route"
  | "messaging-route-delete"
  | "messaging-disconnect"
>;

const APP_NAMES = {
  whatsapp: "WhatsApp",
  discord: "Discord",
  telegram: "Telegram",
} as const;

// A chat a whatsapp-route step may route: its name as the bridge saw it (else
// the row's), and its row when it has one. `phone`: the chat is the step's
// number, shown so the member sees what the agent named (absent when the
// name is that number).
interface WhatsAppCandidate {
  chat: string;
  name: string;
  group: boolean;
  row?: WhatsAppRoute;
  phone?: string;
}

// The member's chats that match the step's name or number: those the bridge
// saw, and those with a row, matched by the seen name, the row's name or the
// chat's number (the server's rule, step-asks-messaging.ts). With a number
// that no such chat has, the number's chat itself, under the step's name
// (task a23a66d3).
function whatsappCandidates(
  step: { chatName: string; phone?: string },
  seen: readonly WhatsAppChatSeen[],
  rows: readonly WhatsAppRoute[],
): WhatsAppCandidate[] {
  const out = new Map<string, WhatsAppCandidate>();
  for (const c of seen)
    if (whatsappChatMatches(c, step))
      out.set(c.chat, { chat: c.chat, name: c.name, group: c.group });
  for (const row of rows) {
    const seenChat = seen.find((c) => c.chat === row.chat);
    if (
      whatsappChatMatches(row, step) ||
      (seenChat !== undefined && whatsappChatMatches(seenChat, step))
    )
      out.set(row.chat, {
        chat: row.chat,
        name: seenChat?.name ?? row.name,
        group: row.group,
      });
  }
  const phone = step.phone;
  const phoneChat = phone === undefined ? null : whatsappPhoneChat(phone);
  if (phoneChat !== null && !out.has(phoneChat))
    out.set(phoneChat, { chat: phoneChat, name: step.chatName, group: false });
  return [...out.values()].map((c) => {
    const row = rows.find((r) => r.chat === c.chat);
    const shown =
      phone !== undefined && c.chat === phoneChat && c.name !== phone
        ? { phone }
        : {};
    return row ? { ...c, ...shown, row } : { ...c, ...shown };
  });
}

// A candidate's name, with the number when it has one to show.
const candidateLabel = (c: WhatsAppCandidate): string =>
  c.phone === undefined ? c.name : `${c.name} (+${c.phone})`;

// A Discord place as one key: its bot, scope and target.
const placeKey = (p: { botId: string; scope: string; targetId: string }) =>
  `${p.botId}:${p.scope}:${p.targetId}`;

// A Discord route's and a WhatsApp row's settings as a messaging-route step
// compares them: a key the route does not store has its default (off, no
// prefix, mention on a group).
function routeNow(r: DiscordRouteWire): Record<string, unknown> {
  return {
    name: r.name,
    agentId: r.agentId,
    trigger: r.trigger,
    replyMode: r.replyMode,
    prefix: r.prefix ?? "",
    includeBots: r.includeBots === true,
    react: r.react === true,
  };
}
function telegramRouteNow(r: TelegramRouteWire): Record<string, unknown> {
  return {
    name: r.name,
    agentId: r.agentId,
    replyMode: r.replyMode,
    prefix: r.prefix ?? "",
  };
}
function rowNow(r: WhatsAppRoute): Record<string, unknown> {
  return {
    name: r.name,
    agentId: r.agentId,
    ...(r.group ? { trigger: r.trigger ?? "mention" } : {}),
    prefix: r.prefix ?? "",
    sendDirect: r.sendDirect === true,
    readOnly: r.readOnly === true,
    ownMessages: r.ownMessages === true,
  };
}

// The right that a step names, or null when it leaves the route's as it is.
// With neither a right nor keepRight the ask is from before Read only, and
// means drafts (shared/action-steps.ts).
function stepRight(
  step: Step<"whatsapp-route" | "discord-route" | "telegram-route">,
): MessagingRight | null {
  if (step.keepRight) return null;
  return messagingRight(
    step.kind === "whatsapp-route"
      ? step
      : { replyMode: step.replyMode ?? "ask" },
  );
}

// The keys of a messaging-route step that name a right.
const RIGHT_KEYS = ["replyMode", "readOnly", "sendDirect"];

// The right that `set` gives a route with these values, as its PATCH does.
function rightAfter(
  set: Record<string, unknown>,
  now: Record<string, unknown> | null,
): MessagingRight {
  const replyMode = set.replyMode ?? now?.replyMode;
  if (typeof replyMode === "string")
    return messagingRight({ replyMode: replyMode as "bot" | "read" | "ask" });
  if (set.readOnly === true) return "read";
  if (set.sendDirect === true) return "auto";
  return messagingRight({
    readOnly: set.readOnly === undefined && now?.readOnly === true,
    sendDirect: set.sendDirect === undefined && now?.sendDirect === true,
  });
}

// The route cards' state and views. `viewOf` draws the card of a route
// step; `body` is the Apply body: the chat picked (sent even before a pick,
// as Apply waits for one) or the Discord place once one is picked.
export function useRouteAsk({
  step,
  askId,
  memberUserId,
  isMobile,
}: {
  step: ActionStepRequest;
  askId: string;
  memberUserId?: string;
  isMobile: boolean;
}): {
  viewOf: (s: RouteStep) => ActionView;
  body: Record<string, unknown> | undefined;
} {
  const { t, rich, language } = useI18n();
  const { agents, users, sessionContext } = useAppState();
  const { muted, blocker } = actionTextStyles(isMobile);
  // A whatsapp-route step reads the chats and rows of the viewer, so only the
  // member the ask is for reads them: another viewer (an owner) would see
  // their own chats. The data is shared and read at boot
  // (ui/route-ask-data.ts), so the card draws its shape at once.
  const viewerId = sessionContext?.userId ?? null;
  const isMember = !!memberUserId && viewerId === memberUserId;
  const waMember = isMember && readsRouteApp(step, "whatsapp");
  const waData = useWhatsAppRouteData(waMember ? viewerId : null);
  const waChats = waData?.chats ?? null;
  const waRows = waData?.rows ?? null;
  const [waPick, setWaPick] = useState<string | null>(null);
  const waCandidates =
    step.kind === "whatsapp-route" && waChats && waRows
      ? whatsappCandidates(step, waChats, waRows)
      : [];
  // One match is picked for the member; several wait for their choice.
  const waChosen =
    waPick !== null && waCandidates.some((c) => c.chat === waPick)
      ? waPick
      : waCandidates.length === 1
        ? waCandidates[0].chat
        : null;
  // A discord-route step reads the viewer's bots, the servers each bot sees
  // and their routes, so only the member the ask is for reads them, as for
  // WhatsApp.
  const dcMember = isMember && readsRouteApp(step, "discord");
  const dcData = useDiscordRouteData(dcMember ? viewerId : null);
  const dcBots = dcData?.bots ?? null;
  const dcRoutes = dcData?.routes ?? [];
  const [dcPick, setDcPick] = useState<string | null>(null);
  const dcPlaces =
    step.kind === "discord-route" && dcBots
      ? discordPlacesMatching(step.placeName, step.scope, dcBots)
      : [];
  const dcChosen =
    (dcPick !== null && dcPlaces.find((p) => placeKey(p) === dcPick)) ||
    (dcPlaces.length === 1 ? dcPlaces[0] : null);
  // A telegram-route step reads the chats the viewer's bot has seen and
  // their routes, so only the member the ask is for reads them, as for
  // WhatsApp.
  const tgMember = isMember && readsRouteApp(step, "telegram");
  const tgData = useTelegramRouteData(tgMember ? viewerId : null);
  const tgChats = tgData?.chats ?? null;
  const tgRoutes = tgData?.routes ?? [];
  const [tgPick, setTgPick] = useState<string | null>(null);
  // The chats whose title holds the step's name (the server's rule,
  // step-asks-messaging.ts).
  const tgCandidates =
    step.kind === "telegram-route" && tgChats
      ? tgChats.filter((c) => chatNameMatches(c.title, step.chatName))
      : [];
  const tgChosen =
    tgPick !== null && tgCandidates.some((c) => c.chat === tgPick)
      ? tgPick
      : tgCandidates.length === 1
        ? tgCandidates[0].chat
        : null;

  // What the agent may do there: now, and after the step. `requested` null: no
  // chat is picked, and the step names no right.
  const rightRow = (
    app: "whatsapp" | "discord" | "telegram",
    current: MessagingRight | undefined,
    requested: MessagingRight | null,
  ): Row => {
    const value = (right: MessagingRight): Value => ({
      value: right,
      label: t(RIGHT_LABEL[right]),
    });
    return {
      key: "rights",
      label: t("integrations.messages.right"),
      ...(current === undefined ? {} : { current: value(current) }),
      requested:
        requested === null
          ? { value: "keep", label: t("integrations.messages.right.keep") }
          : value(requested),
      ...(requested === "auto"
        ? {
            hint: t(
              app === "whatsapp"
                ? "integrations.whatsapp.rows.directHint"
                : "integrations.messages.autoHint",
            ),
          }
        : {}),
    };
  };
  // A step that names no right keeps that of the picked route, and a new one
  // is Read only.
  const requestedRight = (
    s: Parameters<typeof stepRight>[0],
    current: MessagingRight | undefined,
    picked: boolean,
  ) => stepRight(s) ?? current ?? (picked ? "read" : null);

  function whatsappRouteView(s: Step<"whatsapp-route">): ActionView {
    const target = agents.find((a) => a.id === s.agentId);
    const agentName = (id: string) =>
      agents.find((a) => a.id === id)?.name ?? id;
    const picked = waCandidates.find((c) => c.chat === waChosen);
    const row = picked?.row;
    const onOff = (on: boolean): Value => ({
      value: on ? "on" : "off",
      label: on ? t("asks.action.on") : t("asks.action.off"),
    });
    const group = picked ? picked.group : s.trigger !== undefined;
    const trigger = s.trigger ?? "mention";
    const triggerLabel = (v: "mention" | "all"): Value => ({
      value: v,
      label: t(
        v === "all"
          ? "integrations.whatsapp.rows.trigger.all"
          : "integrations.whatsapp.rows.trigger.mention",
      ),
    });
    const rows: Row[] = [
      {
        key: "agent",
        label: t("integrations.whatsapp.rows.agent"),
        ...(row
          ? { current: { value: row.agentId, label: agentName(row.agentId) } }
          : {}),
        requested: { value: s.agentId, label: target?.name ?? s.agentId },
      },
      rightRow(
        "whatsapp",
        row && messagingRight(row),
        requestedRight(s, row && messagingRight(row), picked !== undefined),
      ),
      ...(group
        ? [
            {
              key: "trigger",
              label: t("integrations.whatsapp.rows.trigger"),
              ...(row
                ? { current: triggerLabel(row.trigger ?? "mention") }
                : {}),
              requested: triggerLabel(trigger),
            },
          ]
        : []),
      ...(s.prefix || row?.prefix
        ? [
            {
              key: "prefix",
              label: t("integrations.whatsapp.rows.prefix"),
              ...(row
                ? {
                    current: {
                      value: row.prefix ?? "",
                      label: row.prefix ?? t("asks.action.off"),
                    },
                  }
                : {}),
              requested: {
                value: s.prefix ?? "",
                label: s.prefix ?? t("asks.action.off"),
              },
            },
          ]
        : []),
      ...(s.ownMessages || row?.ownMessages
        ? [
            {
              key: "ownMessages",
              label: t("integrations.whatsapp.rows.ownMessages"),
              ...(row ? { current: onOff(row.ownMessages === true) } : {}),
              requested: onOff(s.ownMessages === true),
            },
          ]
        : []),
    ];
    const member = memberUserId ? memberById(users, memberUserId) : undefined;
    const manager =
      target?.userId && target.userId !== memberUserId
        ? memberById(users, target.userId)
        : undefined;
    const lines: ReactNode[] = [];
    if (manager)
      lines.push(
        <div key="manager" data-ask-action-wa-manager="" style={muted}>
          {rich("asks.action.whatsappManager", {
            member: <Data>{manager.name}</Data>,
          })}
        </div>,
      );
    // No chat matches: Apply cannot run, so the blocker is the one coloured
    // line.
    const waNone = waMember && waChats !== null && waCandidates.length === 0;
    if (target && !belowStandard(agentAccessOf(target)) && !waNone)
      lines.push(
        <div
          key="shell"
          data-ask-action-wa-shell=""
          style={{ ...muted, color: "var(--orange-text)" }}
        >
          {t("integrations.whatsapp.rows.shellWarning")}
        </div>,
      );
    if (!waMember)
      lines.push(
        <div key="other" data-ask-action-wa-other="" style={muted}>
          {rich("asks.action.whatsappOtherMember", {
            member: member ? <Data>{member.name}</Data> : "",
          })}
        </div>,
      );
    else if (waNone)
      lines.push(
        <div
          key="none"
          data-ask-action-wa-none=""
          data-ask-action-blocker=""
          style={blocker}
        >
          {rich("asks.action.whatsappNoMatch", {
            name: <Data>{s.chatName}</Data>,
          })}
        </div>,
      );
    else if (waCandidates.length > 1)
      lines.push(
        <fieldset
          key="pick"
          data-ask-action-wa-pick=""
          style={{ border: "none", margin: "4px 0 0", padding: 0 }}
        >
          <legend style={muted}>
            {t("integrations.whatsapp.rows.chatPrompt")}
          </legend>
          {waCandidates.map((c) => (
            <label
              key={c.chat}
              data-ask-action-chat={c.chat}
              style={{ display: "flex", gap: 6, alignItems: "baseline" }}
            >
              <input
                type="radio"
                name={`ask-${askId}-chat`}
                value={c.chat}
                checked={waChosen === c.chat}
                onChange={() => setWaPick(c.chat)}
              />
              <span {...noTranslate()}>{candidateLabel(c)}</span>
              {c.group && (
                <span style={muted}>
                  {t("integrations.whatsapp.rows.group")}
                </span>
              )}
            </label>
          ))}
        </fieldset>,
      );
    if (row && row.agentId !== s.agentId)
      lines.push(
        <div key="moves" data-ask-action-wa-moves="" style={muted}>
          {rich("asks.action.whatsappMoves", {
            agent: <Data>{agentName(row.agentId)}</Data>,
          })}
        </div>,
      );
    return {
      name: `WhatsApp: ${picked ? candidateLabel(picked) : s.chatName}`,
      loading: waMember && waChats === null,
      rows,
      lines,
      marks: {
        "data-ask-action-agent": s.agentId,
        ...(waChosen ? { "data-ask-action-chat-picked": waChosen } : {}),
      },
      gone: target ? null : t("asks.action.gone"),
      noApply: !waMember,
      waiting: waChosen === null,
    };
  }

  const otherMember =
    !isMember &&
    otherMemberLine({
      memberById: (id) => memberById(users, id),
      memberUserId,
      muted,
      rich,
    });

  // The member's routes in an app, null until they are read. `unread`: the
  // read failed.
  const routesIn = (
    app: "whatsapp" | "discord" | "telegram",
  ): {
    list: { id: string; name: string; agentId: string; dead?: string }[] | null;
    unread: boolean;
  } => {
    const data =
      app === "discord" ? dcData : app === "telegram" ? tgData : waData;
    return {
      list: (data && ("rows" in data ? data.rows : data.routes)) ?? null,
      unread: data?.routesUnread === true,
    };
  };

  // Holds the place of the line that says what goes.
  const loadingLine = (
    <div key="loading" style={muted}>
      <LoadingDots />
    </div>
  );

  function routeDeleteView(s: Step<"messaging-route-delete">): ActionView {
    const { list, unread } = routesIn(s.app);
    const found = list?.find((r) => r.id === s.routeId);
    // A dead route stopped before.
    const agent = found?.dead
      ? undefined
      : agents.find((a) => a.id === found?.agentId);
    const gone = isMember && list !== null && !unread && !found;
    return {
      name: t("asks.action.routeName", {
        app: APP_NAMES[s.app],
        name: found?.name ?? s.routeId,
      }),
      lines: [
        isMember && list === null && loadingLine,
        agent && (
          <div key="stops" style={muted}>
            {rich("asks.action.routeDeleteHint", {
              agent: <Data>{agent.name}</Data>,
            })}
          </div>
        ),
        unread && !found && (
          <div key="unread" style={muted}>
            {t("asks.action.routeUnread")}
          </div>
        ),
        otherMember,
      ],
      marks: { "data-ask-action-route": s.routeId },
      gone: gone ? t("asks.action.routeGone") : null,
      goneDone: true,
      noApply: !isMember,
      // The member who confirms has seen which route goes.
      waiting: list === null,
    };
  }

  function disconnectView(s: Step<"messaging-disconnect">): ActionView {
    const { list, unread } = routesIn(s.app);
    const lost = (
      s.app === "discord" ? dcRoutes.filter((r) => r.botId === s.botId) : list
    )?.map((r) => r.name);
    const bot =
      s.app === "discord"
        ? dcBots?.find((b) => b.botId === s.botId)?.name
        : undefined;
    return {
      name: bot
        ? t("asks.action.routeName", { app: APP_NAMES[s.app], name: bot })
        : APP_NAMES[s.app],
      lines: [
        isMember && list === null && loadingLine,
        (unread || !!lost?.length) && (
          <div key="lost" data-ask-action-routes-lost="" style={muted}>
            {unread
              ? t("asks.action.routesLostUnread")
              : rich("asks.action.routesLost", {
                  routes: nameValues(lost ?? [], language),
                })}
          </div>
        ),
        otherMember,
      ],
      marks: { "data-ask-action-disconnect": s.app },
      gone: null,
      noApply: !isMember,
      // The member who confirms has seen which routes go.
      waiting: list === null,
    };
  }

  // The route's name and app, and a row per key of `set`: the value now
  // (the default when the route stores no key) and the one asked. Only the
  // member reads their routes; a route their list no longer has is gone.
  function messagingRouteView(s: Step<"messaging-route">): ActionView {
    const list: { id: string }[] | null =
      s.app === "discord"
        ? (dcData?.routes ?? null)
        : s.app === "telegram"
          ? (tgData?.routes ?? null)
          : waRows;
    const found = list?.find((r) => r.id === s.routeId);
    const now: Record<string, unknown> | null = !found
      ? null
      : s.app === "discord"
        ? routeNow(found as DiscordRouteWire)
        : s.app === "telegram"
          ? telegramRouteNow(found as TelegramRouteWire)
          : rowNow(found as WhatsAppRoute);
    const onOff = (v: unknown) => t(v ? "asks.action.on" : "asks.action.off");
    const agentName = (id: unknown) =>
      agents.find((a) => a.id === id)?.name ?? String(id);
    const dc = s.app === "discord";
    const label = (key: string): string => {
      switch (key) {
        case "name":
          return t("integrations.whatsapp.rows.name");
        case "agentId":
          return t("integrations.whatsapp.rows.agent");
        case "trigger":
          return t(
            dc
              ? "integrations.discord.routes.trigger"
              : "integrations.whatsapp.rows.trigger",
          );
        case "prefix":
          return t("integrations.whatsapp.rows.prefix");
        case "includeBots":
          return t("integrations.discord.routes.includeBots");
        case "react":
          return t("integrations.discord.routes.react");
        case "ownMessages":
          return t("integrations.whatsapp.rows.ownMessages");
        default:
          return key;
      }
    };
    const valueOf = (key: string, v: unknown): Value => {
      const value = String(v);
      switch (key) {
        case "agentId":
          return { value, label: agentName(v) };
        case "trigger":
          return {
            value,
            label: t(
              dc
                ? v === "all"
                  ? "integrations.discord.routes.trigger.all"
                  : "integrations.discord.routes.trigger.mention"
                : v === "all"
                  ? "integrations.whatsapp.rows.trigger.all"
                  : "integrations.whatsapp.rows.trigger.mention",
            ),
          };
        case "prefix":
          return { value, label: value || t("asks.action.off") };
        case "includeBots":
        case "react":
        case "ownMessages":
          return { value, label: onOff(v) };
        default:
          return { value, label: value };
      }
    };
    const target =
      typeof s.set.agentId === "string"
        ? agents.find((a) => a.id === s.set.agentId)
        : undefined;
    const lines: ReactNode[] = [];
    if (target && !belowStandard(agentAccessOf(target)))
      lines.push(
        <div
          key="shell"
          data-ask-action-route-shell=""
          style={{ ...muted, color: "var(--orange-text)" }}
        >
          {t(
            dc
              ? "integrations.discord.routes.shellWarning"
              : s.app === "telegram"
                ? "integrations.telegram.routes.shellWarning"
                : "integrations.whatsapp.rows.shellWarning",
          )}
        </div>,
      );
    lines.push(otherMember);
    const routeName = (found as { name?: string } | undefined)?.name;
    return {
      name: t("asks.action.routeName", {
        app: APP_NAMES[s.app],
        name: routeName ?? s.routeId,
      }),
      rows: [
        ...Object.entries(s.set)
          .filter(([key]) => !RIGHT_KEYS.includes(key))
          .map(([key, value]) => ({
            key,
            label: label(key),
            ...(now ? { current: valueOf(key, now[key]) } : {}),
            requested: valueOf(key, value),
          })),
        ...(RIGHT_KEYS.some((key) => key in s.set)
          ? [
              rightRow(
                s.app,
                now ? rightAfter({}, now) : undefined,
                rightAfter({ ...s.set }, now),
              ),
            ]
          : []),
      ],
      loading: isMember && list === null,
      lines,
      marks: { "data-ask-action-route": s.routeId },
      gone:
        isMember && list !== null && !found ? t("asks.action.routeGone") : null,
      noApply: !isMember,
    };
  }
  function discordRouteView(s: Step<"discord-route">): ActionView {
    const target = agents.find((a) => a.id === s.agentId);
    const agentName = (id: string) =>
      agents.find((a) => a.id === id)?.name ?? id;
    const route = dcChosen
      ? dcRoutes.find(
          (r) =>
            r.botId === dcChosen.botId &&
            r.scope === dcChosen.scope &&
            r.targetId === dcChosen.targetId,
        )
      : undefined;
    // "#general", "Category Talk" or "Whole server".
    const placeLabel = (p: DiscordPlace) =>
      p.scope === "channel"
        ? `#${p.name}`
        : p.scope === "category"
          ? t("integrations.discord.routes.inCategory", { name: p.name })
          : t("integrations.discord.routes.scope.server");
    const manyBots = (dcBots?.length ?? 0) > 1;
    const botName = (botId: string) =>
      dcBots?.find((b) => b.botId === botId)?.name ?? botId;
    const onOff = (on: boolean): Value => ({
      value: on ? "on" : "off",
      label: on ? t("asks.action.on") : t("asks.action.off"),
    });
    const triggerLabel = (v: DiscordRouteTrigger): Value => ({
      value: v,
      label: t(
        v === "all"
          ? "integrations.discord.routes.trigger.all"
          : "integrations.discord.routes.trigger.mention",
      ),
    });
    const prefixLabel = (v: string | undefined): Value => ({
      value: v ?? "",
      label: v ?? t("asks.action.off"),
    });
    const rows: Row[] = [
      {
        key: "agent",
        label: t("integrations.whatsapp.rows.agent"),
        ...(route
          ? {
              current: {
                value: route.agentId,
                label: agentName(route.agentId),
              },
            }
          : {}),
        requested: { value: s.agentId, label: target?.name ?? s.agentId },
      },
      rightRow(
        "discord",
        route && messagingRight(route),
        requestedRight(s, route && messagingRight(route), dcChosen !== null),
      ),
      {
        key: "trigger",
        label: t("integrations.discord.routes.trigger"),
        ...(route ? { current: triggerLabel(route.trigger) } : {}),
        requested: triggerLabel(s.trigger ?? "mention"),
      },
      ...(s.prefix || route?.prefix
        ? [
            {
              key: "prefix",
              label: t("integrations.whatsapp.rows.prefix"),
              ...(route ? { current: prefixLabel(route.prefix) } : {}),
              requested: prefixLabel(s.prefix),
            },
          ]
        : []),
      ...(s.includeBots || route?.includeBots
        ? [
            {
              key: "includeBots",
              label: t("integrations.discord.routes.includeBots"),
              ...(route ? { current: onOff(route.includeBots === true) } : {}),
              requested: onOff(s.includeBots === true),
            },
          ]
        : []),
      ...(s.react || route?.react
        ? [
            {
              key: "react",
              label: t("integrations.discord.routes.react"),
              ...(route ? { current: onOff(route.react === true) } : {}),
              requested: onOff(s.react === true),
            },
          ]
        : []),
    ];
    const member = memberUserId ? memberById(users, memberUserId) : undefined;
    const manager =
      target?.userId && target.userId !== memberUserId
        ? memberById(users, target.userId)
        : undefined;
    const lines: ReactNode[] = [];
    if (manager)
      lines.push(
        <div key="manager" data-ask-action-dc-manager="" style={muted}>
          {rich("asks.action.discordManager", {
            member: <Data>{manager.name}</Data>,
          })}
        </div>,
      );
    // No place matches: Apply cannot run, so the blocker is the one coloured
    // line.
    const dcNone = dcMember && dcBots !== null && dcPlaces.length === 0;
    if (target && !belowStandard(agentAccessOf(target)) && !dcNone)
      lines.push(
        <div
          key="shell"
          data-ask-action-dc-shell=""
          style={{ ...muted, color: "var(--orange-text)" }}
        >
          {t("integrations.discord.routes.shellWarning")}
        </div>,
      );
    if (!dcMember)
      lines.push(
        <div key="other" data-ask-action-dc-other="" style={muted}>
          {rich("asks.action.discordOtherMember", {
            member: member ? <Data>{member.name}</Data> : "",
          })}
        </div>,
      );
    else if (dcNone)
      lines.push(
        <div
          key="none"
          data-ask-action-dc-none=""
          data-ask-action-blocker=""
          style={blocker}
        >
          {rich("asks.action.discordNoMatch", {
            name: <Data>{s.placeName}</Data>,
          })}
        </div>,
      );
    else if (dcPlaces.length > 1)
      lines.push(
        <fieldset
          key="pick"
          data-ask-action-dc-pick=""
          style={{ border: "none", margin: "4px 0 0", padding: 0 }}
        >
          <legend style={muted}>{t("asks.action.discordPlacePrompt")}</legend>
          {dcPlaces.map((p) => (
            <label
              key={placeKey(p)}
              style={{ display: "flex", gap: 6, alignItems: "baseline" }}
            >
              <input
                type="radio"
                name={`ask-${askId}-place`}
                value={placeKey(p)}
                checked={
                  dcChosen !== null && placeKey(dcChosen) === placeKey(p)
                }
                onChange={() => setDcPick(placeKey(p))}
              />
              <span {...noTranslate()}>{placeLabel(p)}</span>
              <span style={muted} {...noTranslate()}>
                {manyBots
                  ? `${p.guildName} · ${botName(p.botId)}`
                  : p.guildName}
              </span>
            </label>
          ))}
        </fieldset>,
      );
    if (route && route.agentId !== s.agentId)
      lines.push(
        <div key="moves" data-ask-action-dc-moves="" style={muted}>
          {rich("asks.action.discordMoves", {
            agent: <Data>{agentName(route.agentId)}</Data>,
          })}
        </div>,
      );
    return {
      name: `Discord: ${
        dcChosen
          ? dcChosen.scope === "server"
            ? dcChosen.guildName
            : placeLabel(dcChosen)
          : s.placeName
      }`,
      loading: dcMember && dcBots === null,
      rows,
      lines,
      marks: {
        "data-ask-action-agent": s.agentId,
        ...(dcChosen
          ? { "data-ask-action-place-picked": placeKey(dcChosen) }
          : {}),
      },
      gone: target ? null : t("asks.action.gone"),
      noApply: !dcMember,
      waiting: dcChosen === null,
    };
  }

  // The chat picked (one of the chats the bot has seen whose title matches),
  // and the agent, the replies and the prefix: the value now when the chat
  // has a route, and the one asked.
  function telegramRouteView(s: Step<"telegram-route">): ActionView {
    const target = agents.find((a) => a.id === s.agentId);
    const agentName = (id: string) =>
      agents.find((a) => a.id === id)?.name ?? id;
    const route = tgChosen
      ? tgRoutes.find((r) => r.chat === tgChosen)
      : undefined;
    const chatTitle = (chat: string) =>
      tgChats?.find((c) => c.chat === chat)?.title ?? chat;
    const prefixLabel = (v: string | undefined): Value => ({
      value: v ?? "",
      label: v ?? t("asks.action.off"),
    });
    const rows: Row[] = [
      {
        key: "agent",
        label: t("integrations.whatsapp.rows.agent"),
        ...(route
          ? {
              current: {
                value: route.agentId,
                label: agentName(route.agentId),
              },
            }
          : {}),
        requested: { value: s.agentId, label: target?.name ?? s.agentId },
      },
      rightRow(
        "telegram",
        route && messagingRight(route),
        requestedRight(s, route && messagingRight(route), tgChosen !== null),
      ),
      ...(s.prefix || route?.prefix
        ? [
            {
              key: "prefix",
              label: t("integrations.whatsapp.rows.prefix"),
              ...(route ? { current: prefixLabel(route.prefix) } : {}),
              requested: prefixLabel(s.prefix),
            },
          ]
        : []),
    ];
    const member = memberUserId ? memberById(users, memberUserId) : undefined;
    const manager =
      target?.userId && target.userId !== memberUserId
        ? memberById(users, target.userId)
        : undefined;
    const lines: ReactNode[] = [];
    if (manager)
      lines.push(
        <div key="manager" data-ask-action-tg-manager="" style={muted}>
          {rich("asks.action.telegramManager", {
            member: <Data>{manager.name}</Data>,
          })}
        </div>,
      );
    // No chat matches: Apply cannot run, so the blocker is the one coloured
    // line.
    const tgNone = tgMember && tgChats !== null && tgCandidates.length === 0;
    if (target && !belowStandard(agentAccessOf(target)) && !tgNone)
      lines.push(
        <div
          key="shell"
          data-ask-action-tg-shell=""
          style={{ ...muted, color: "var(--orange-text)" }}
        >
          {t("integrations.telegram.routes.shellWarning")}
        </div>,
      );
    if (!tgMember)
      lines.push(
        <div key="other" data-ask-action-tg-other="" style={muted}>
          {rich("asks.action.telegramOtherMember", {
            member: member ? <Data>{member.name}</Data> : "",
          })}
        </div>,
      );
    else if (tgNone)
      lines.push(
        <div
          key="none"
          data-ask-action-tg-none=""
          data-ask-action-blocker=""
          style={blocker}
        >
          {rich("asks.action.telegramNoMatch", {
            name: <Data>{s.chatName}</Data>,
          })}
        </div>,
      );
    else if (tgCandidates.length > 1)
      lines.push(
        <fieldset
          key="pick"
          data-ask-action-tg-pick=""
          style={{ border: "none", margin: "4px 0 0", padding: 0 }}
        >
          <legend style={muted}>{t("asks.action.telegramChatPrompt")}</legend>
          {tgCandidates.map((c) => (
            <label
              key={c.chat}
              style={{ display: "flex", gap: 6, alignItems: "baseline" }}
            >
              <input
                type="radio"
                name={`ask-${askId}-chat`}
                value={c.chat}
                checked={tgChosen === c.chat}
                onChange={() => setTgPick(c.chat)}
              />
              <span {...noTranslate()}>{c.title}</span>
            </label>
          ))}
        </fieldset>,
      );
    if (route && route.agentId !== s.agentId)
      lines.push(
        <div key="moves" data-ask-action-tg-moves="" style={muted}>
          {rich("asks.action.telegramMoves", {
            agent: <Data>{agentName(route.agentId)}</Data>,
          })}
        </div>,
      );
    return {
      name: `Telegram: ${tgChosen ? chatTitle(tgChosen) : s.chatName}`,
      loading: tgMember && tgChats === null,
      rows,
      lines,
      marks: {
        "data-ask-action-agent": s.agentId,
        ...(tgChosen ? { "data-ask-action-chat-picked": tgChosen } : {}),
      },
      gone: target ? null : t("asks.action.gone"),
      noApply: !tgMember,
      waiting: tgChosen === null,
    };
  }

  function viewOf(s: RouteStep): ActionView {
    switch (s.kind) {
      case "whatsapp-route":
        return whatsappRouteView(s);
      case "discord-route":
        return discordRouteView(s);
      case "telegram-route":
        return telegramRouteView(s);
      case "messaging-route":
        return messagingRouteView(s);
      case "messaging-route-delete":
        return routeDeleteView(s);
      case "messaging-disconnect":
        return disconnectView(s);
    }
  }

  const body =
    step.kind === "whatsapp-route"
      ? { chat: waChosen }
      : step.kind === "telegram-route"
        ? { chat: tgChosen }
        : step.kind === "discord-route" && dcChosen
          ? {
              botId: dcChosen.botId,
              guildId: dcChosen.guildId,
              scope: dcChosen.scope,
              targetId: dcChosen.targetId,
            }
          : undefined;
  return { viewOf, body };
}
