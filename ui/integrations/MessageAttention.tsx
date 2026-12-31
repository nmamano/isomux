// Needs attention, at the top of the Messages page (task eea114cc): a
// connection that is down, an app that reports a problem or no longer reports,
// a chat whose route reaches no agent, an agent that cannot run, and the
// messages of the last day that got lost. Each row holds what ends it. Nothing
// when all is well.

import { useContext, type ReactNode } from "react";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState } from "../store.tsx";
import { Data } from "../components/Data.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";
import { noTranslate } from "../no-translate.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import type { AgentStuck } from "../../shared/message-log.ts";
import { DISCORD_APP } from "../../shared/discord.ts";
import { TELEGRAM_APP } from "../../shared/telegram.ts";
import { WHATSAPP_APP } from "../../shared/whatsapp.ts";
import { DiscordConnectForm, DISCORD_REASON } from "./DiscordSection.tsx";
import { TelegramConnectForm, TELEGRAM_REASON } from "./TelegramSection.tsx";
import { WhatsAppLinkForm, WHATSAPP_REASON } from "./WhatsAppSection.tsx";
import { DEAD_TEXT, useWhen, type SectionProps } from "./message-parts.tsx";
import {
  appSourceState,
  botSource,
  sourceState,
  whatsappSource,
  type AppSourceState,
  type MessagesData,
} from "./messages-data.ts";
import { Btn, card, hintText, Logo, Placeholder } from "./kit.tsx";

// How long a connection is gone before the card says so: most come back at
// once.
export const LOST_AFTER_MS = 60_000;

const AGENT_TITLE = {
  stopped: "integrations.messages.attention.agent.stopped",
  signed_out: "integrations.messages.attention.agent.signedOut",
  usage_limit: "integrations.messages.attention.agent.usageLimit",
  agent_error: "integrations.messages.attention.agent.error",
} as const satisfies Record<AgentStuck["reason"], string>;

const APP_TITLE = {
  down: "integrations.messages.attention.appDown",
  problem: "integrations.messages.attention.appProblem",
  late: "integrations.messages.attention.appLate",
} as const satisfies Partial<Record<AppSourceState, string>>;

interface Row {
  kind: "source" | "route" | "agent" | "lost";
  id: string;
  app?: string;
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  form?: ReactNode;
}

export function useAttention({
  data,
  now,
  open,
  setOpen,
  onLost,
}: {
  data: MessagesData;
  now: number;
  // The Log with the lost messages.
  onLost: () => void;
} & Pick<SectionProps, "open" | "setOpen">): Row[] {
  const { t, tn, rich, language } = useI18n();
  // Chinese puts no space between sentences.
  const sentences = (list: string[]) => list.join(language === "zh" ? "" : " ");
  const when = useWhen();
  const write = useCan("environment", "write");
  const openLink = useContext(OfficeLinkOpener);
  const { agents, whatsappStatus, discordBots, telegramBot } = useAppState();
  const sources = data.sources.value;
  const paused = sources?.paused === true;
  const rows: Row[] = [];

  // A connection that is dead, or gone for a while.
  const down = (
    source: { id: string; app: string; name?: string },
    is: { connected: boolean; dead: boolean; since?: number },
    reason: PlainMessageKey | null,
    fix: { action?: ReactNode; form?: ReactNode },
  ) => {
    const state = sourceState(is, paused);
    const gone = is.since !== undefined && now - is.since >= LOST_AFTER_MS;
    if (state !== "dead" && !(state === "lost" && gone)) return;
    rows.push({
      kind: "source",
      id: source.id,
      app: source.app,
      title: t("integrations.messages.attention.down", {
        app: source.name ? `${source.app} (${source.name})` : source.app,
      }),
      detail: sentences([
        ...(state === "dead" && reason
          ? [t(reason)]
          : [t("integrations.messages.attention.retry")]),
        ...(is.since === undefined
          ? []
          : [
              t("integrations.messages.attention.since", {
                time: when(is.since),
              }),
            ]),
      ]),
      ...(state === "dead" && write ? fix : {}),
    });
  };
  // The token form of a dead bot opens in its row.
  const reconnect = (
    id: string,
    form: ReactNode,
    hook: Record<`data-${string}`, string>,
  ) =>
    open?.kind === "connect" && open.id === id
      ? { form }
      : {
          action: (
            <Btn
              small
              kind="primary"
              onClick={() => setOpen({ kind: "connect", id })}
              {...hook}
            >
              {t("integrations.discord.reconnect")}
            </Btn>
          ),
        };

  const whatsapp =
    whatsappStatus?.state === "linked" || whatsappStatus?.state === "dead"
      ? whatsappStatus
      : null;
  if (whatsapp)
    down(
      { id: WHATSAPP_APP, app: "WhatsApp" },
      whatsappSource(whatsapp),
      whatsapp.state === "dead" ? WHATSAPP_REASON[whatsapp.reason] : null,
      { form: <WhatsAppLinkForm again /> },
    );
  for (const bot of discordBots ?? []) {
    const id = `${DISCORD_APP}:${bot.id}`;
    down(
      {
        id,
        app: "Discord",
        ...((discordBots?.length ?? 0) > 1 ? { name: bot.name } : {}),
      },
      botSource(bot),
      bot.status.state === "dead" ? DISCORD_REASON[bot.status.reason] : null,
      reconnect(id, <DiscordConnectForm onClose={() => setOpen(null)} />, {
        "data-discord-reconnect": bot.id,
      }),
    );
  }
  if (telegramBot) {
    const id = `${TELEGRAM_APP}:${telegramBot.id}`;
    down(
      { id, app: "Telegram" },
      botSource(telegramBot),
      telegramBot.status.state === "dead"
        ? TELEGRAM_REASON[telegramBot.status.reason]
        : null,
      reconnect(id, <TelegramConnectForm onClose={() => setOpen(null)} />, {
        "data-telegram-reconnect": "",
      }),
    );
  }

  // The member's own apps that report. One that a person stopped is as they
  // want it.
  for (const { id, app } of sources?.sources ?? []) {
    const state = app && appSourceState(app, now);
    if (!app || !state || !(state in APP_TITLE)) continue;
    rows.push({
      kind: "source",
      id,
      app: app.name,
      title: rich(APP_TITLE[state as keyof typeof APP_TITLE], {
        app: <Data>{app.name}</Data>,
      }),
      detail:
        state === "problem" ? (
          <span {...noTranslate()}>{app.problem}</span>
        ) : (
          t("integrations.messages.attention.lastReport", {
            time: when(app.reportedAt),
          })
        ),
      action: openLink && (
        <Btn
          small
          onClick={() => openLink({ page: "apps" })}
          data-message-open-apps=""
        >
          {t("integrations.messages.go.apps")}
        </Btn>
      ),
    });
  }

  // The routes of an app that is not connected are not in use.
  const lists = [
    { app: "WhatsApp", routes: whatsapp ? data.whatsapp.value : null },
    { app: "Discord", routes: discordBots ? data.discord.value : null },
    { app: "Telegram", routes: telegramBot ? data.telegram.value : null },
  ];
  for (const { app, routes } of lists)
    for (const r of routes ?? [])
      if (r.dead)
        rows.push({
          kind: "route",
          id: r.id,
          app,
          title: rich("integrations.messages.attention.route", {
            chat: <Data>{r.name}</Data>,
          }),
          detail: t("integrations.messages.attention.unseen", {
            reason: t(DEAD_TEXT[r.dead]),
          }),
          action: write && (
            <Btn
              small
              onClick={() => setOpen({ kind: "edit", id: r.id })}
              data-message-fix={r.id}
            >
              {t("common.edit")}
            </Btn>
          ),
        });

  for (const stuck of sources?.agents ?? []) {
    const agent = agents.find((a) => a.id === stuck.agentId);
    if (!agent) continue;
    rows.push({
      kind: "agent",
      id: agent.id,
      title: rich(AGENT_TITLE[stuck.reason], {
        agent: <Data>{agent.name}</Data>,
      }),
      detail: sentences([
        stuck.waiting > 0
          ? tn("integrations.messages.attention.waiting", stuck.waiting)
          : t("integrations.messages.attention.willWait"),
        ...(stuck.until === undefined
          ? []
          : [
              t("integrations.messages.attention.until", {
                time: when(stuck.until),
              }),
            ]),
      ]),
      action: openLink && (
        <Btn small onClick={() => openLink({ agentId: agent.id })}>
          {t("integrations.messages.go.agent")}
        </Btn>
      ),
    });
  }

  const { refused = 0, unreadable = 0 } = sources?.lost ?? {};
  if (refused + unreadable > 0)
    rows.push({
      kind: "lost",
      id: "lost",
      title: tn("integrations.messages.attention.lost", refused + unreadable),
      detail:
        unreadable === 0
          ? t("integrations.messages.attention.dropped", { refused })
          : refused === 0
            ? t("integrations.messages.attention.unreadable", { unreadable })
            : t("integrations.messages.attention.droppedAndUnreadable", {
                refused,
                unreadable,
              }),
      action: (
        <Btn small onClick={onLost}>
          {t("integrations.messages.attention.show")}
        </Btn>
      ),
    });
  return rows;
}

export function MessageAttention({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <AttentionCard data-messages-attention="shown">
      {rows.map((row) => (
        <AttentionRow key={`${row.kind}:${row.id}`} row={row} />
      ))}
    </AttentionCard>
  );
}

// The space of as many rows as this device showed last, until the first
// answer.
export function HeldAttention({ rows }: { rows: number }) {
  if (rows === 0) return null;
  return (
    <Reserved dim>
      <AttentionCard>
        {Array.from({ length: rows }, (_, i) => (
          <AttentionRow
            key={i}
            row={{
              kind: "source",
              id: String(i),
              title: <Placeholder width="12em" />,
              detail: <Placeholder width="18em" />,
              action: (
                <Btn small disabled>
                  <Placeholder width="3em" />
                </Btn>
              ),
            }}
          />
        ))}
      </AttentionCard>
    </Reserved>
  );
}

function AttentionCard({
  children,
  ...data
}: {
  children: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  const { t } = useI18n();
  return (
    <section
      {...data}
      style={{
        ...card,
        border: "1px solid var(--orange-border)",
        boxShadow: "inset 4px 0 0 var(--orange-border)",
        marginBottom: 14,
      }}
    >
      <h2 style={{ fontSize: 13, fontWeight: 700, margin: "0 0 8px" }}>
        {t("integrations.messages.attention")}
      </h2>
      {children}
    </section>
  );
}

function AttentionRow({ row }: { row: Row }) {
  const { isMobile } = useAppState();
  return (
    <div
      data-messages-attention-row={row.kind}
      data-messages-attention-id={row.id}
      style={{
        borderTop: "1px solid var(--border-subtle)",
        padding: "10px 2px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: isMobile ? "wrap" : undefined,
        }}
      >
        {row.app && <Logo label={row.app} />}
        <div
          style={{
            flex: isMobile ? "1 1 calc(100% - 38px)" : 1,
            minWidth: 0,
            overflowWrap: "anywhere",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600 }}>{row.title}</div>
          {row.detail && (
            <div style={{ ...hintText, fontSize: 11.5, marginTop: 2 }}>
              {row.detail}
            </div>
          )}
        </div>
        {row.action && (
          <div style={{ marginLeft: isMobile && row.app ? 38 : undefined }}>
            {row.action}
          </div>
        )}
      </div>
      {row.form && <div style={{ marginTop: 10 }}>{row.form}</div>}
    </div>
  );
}
