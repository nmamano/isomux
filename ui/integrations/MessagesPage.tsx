// The Messages page (task eea114cc): what needs attention, the member's
// messaging apps with the chats that go to an agent, and the log of what
// happened to each message. Only the viewer's own.

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { getMessagesLayout, setMessagesLayout } from "../device-settings.ts";
import { DISCORD_APP } from "../../shared/discord.ts";
import { GMAIL_APP, type GmailSignInError } from "../../shared/gmail.ts";
import { TELEGRAM_APP } from "../../shared/telegram.ts";
import { WHATSAPP_APP } from "../../shared/whatsapp.ts";
import { GmailSection } from "./GmailSection.tsx";
import { WhatsAppSection } from "./WhatsAppSection.tsx";
import { DiscordSection } from "./DiscordSection.tsx";
import { TelegramSection } from "./TelegramSection.tsx";
import {
  HeldAttention,
  MessageAttention,
  useAttention,
} from "./MessageAttention.tsx";
import { MessageLog, type LogFilter } from "./MessageLog.tsx";
import type { OpenForm } from "./message-parts.tsx";
import { useMessagesData } from "./messages-data.ts";
import { tabListStyle, tabStyle } from "./ScopeTabsCard.tsx";
import { Pill, Placeholder, card, hintText } from "./kit.tsx";

const TABS = ["chats", "log"] as const;
type Tab = (typeof TABS)[number];

// The time now, for the words that depend on it.
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function MessagesPage({
  gmailSignIn = null,
}: {
  // How a Gmail sign-in that just came back ended.
  gmailSignIn?: "ok" | GmailSignInError | null;
}) {
  const { t } = useI18n();
  const { isMobile, whatsappStatus, discordBots, telegramBot, gmailStatus } =
    useAppState();
  const data = useMessagesData();
  const now = useNow(30_000);
  const id = useId();
  const [tab, setTab] = useState<Tab>("chats");
  // Null until the Log opens for the first time.
  const [filter, setFilter] = useState<LogFilter | null>(null);
  // What the page says of that sign-in, until the member cancels or tries again.
  const [gmailBackOver, setGmailBackOver] = useState(false);
  const endGmailBack = () => setGmailBackOver(true);
  const [open, setOpenForm] = useState<OpenForm | null>(null);
  const setOpen = (next: OpenForm | null) => {
    setOpenForm(next);
    // The form of a chat is on that tab.
    if (next && next.kind !== "connect") setTab("chats");
  };
  // The Edit of a row in Needs attention opens a form that can be far below.
  useEffect(() => {
    if (open?.kind !== "edit") return;
    document
      .querySelector(`[data-message-route="${CSS.escape(open.id)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  const sources = data.sources.value;
  const lost = sources ? sources.lost.refused + sources.lost.unreadable : 0;
  // The Log opens on the lost messages, when there are some.
  const show = (next: Tab) => {
    setTab(next);
    if (next === "log" && filter === null)
      setFilter(lost > 0 ? "problems" : "all");
  };
  const attention = useAttention({
    data,
    now,
    open,
    setOpen,
    onLost: () => {
      setFilter("problems");
      setTab("log");
    },
    onGmailSignIn: endGmailBack,
  });
  // Each answer: the next load holds this many rows.
  const [held] = useState(getMessagesLayout);
  const answered =
    (sources !== null || data.sources.failed) &&
    (whatsappStatus !== null || data.stateFailed.whatsapp) &&
    (discordBots !== null || data.stateFailed.discord) &&
    (telegramBot !== undefined || data.stateFailed.telegram) &&
    (gmailStatus !== undefined || data.stateFailed.gmail);
  useEffect(() => {
    if (answered)
      setMessagesLayout({ attention: attention.length, lost: lost > 0 });
  }, [answered, attention.length, lost]);

  const paused = sources?.paused === true;
  const section = {
    paused,
    open,
    setOpen,
    known: (source: string) => sources?.sources.find((s) => s.id === source),
  };
  const manyBots = (discordBots?.length ?? 0) > 1;
  const connected = [
    ...(gmailStatus ? [{ id: GMAIL_APP, label: "Gmail" }] : []),
    ...(whatsappStatus?.state === "linked" || whatsappStatus?.state === "dead"
      ? [{ id: WHATSAPP_APP, label: "WhatsApp" }]
      : []),
    ...(discordBots ?? []).map((b) => ({
      id: `${DISCORD_APP}:${b.id}`,
      label: manyBots ? `Discord (${b.name})` : "Discord",
    })),
    ...(telegramBot
      ? [{ id: `${TELEGRAM_APP}:${telegramBot.id}`, label: "Telegram" }]
      : []),
  ];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = tab === "chats" ? "log" : "chats";
    show(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  return (
    <div data-messages-page="">
      {answered ? (
        <MessageAttention rows={attention} />
      ) : (
        <HeldAttention rows={held.attention} />
      )}
      <section data-integrations-card="messages" style={card}>
        <div
          role="tablist"
          aria-label={t("integrations.tabs.messages")}
          onKeyDown={onKeyDown}
          style={tabListStyle}
        >
          {TABS.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-tab-${name}`}
              aria-controls={`${id}-panel-${name}`}
              aria-selected={name === tab}
              tabIndex={name === tab ? 0 : -1}
              data-message-tab={name}
              onClick={() => show(name)}
              style={tabStyle(name === tab, false, isMobile)}
            >
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  fontSize: 13,
                  fontWeight: 700,
                }}
              >
                {t(
                  name === "chats"
                    ? "integrations.messages.tab.chats"
                    : "integrations.messages.tab.log",
                )}
                {name === "log" &&
                  (answered ? (
                    lost > 0 && (
                      <Pill tone="red" data-message-tab-lost={String(lost)}>
                        {lost}
                      </Pill>
                    )
                  ) : held.lost ? (
                    <span aria-hidden style={{ opacity: 0.45 }}>
                      <Pill tone="red">
                        <Placeholder width="0.6em" />
                      </Pill>
                    </span>
                  ) : null)}
              </span>
            </button>
          ))}
        </div>
        {/* It stays: a half-filled form outlives a look at the log. */}
        <div
          role="tabpanel"
          id={`${id}-panel-chats`}
          aria-labelledby={`${id}-tab-chats`}
          hidden={tab !== "chats"}
        >
          {paused && (
            <p
              data-messages-paused=""
              style={{
                ...hintText,
                color: "var(--orange-text)",
                margin: "0 0 10px",
              }}
            >
              {t("integrations.messages.paused")}
            </p>
          )}
          <GmailSection
            {...section}
            routes={data.gmail}
            failed={data.stateFailed.gmail && gmailStatus === undefined}
            back={gmailBackOver ? null : gmailSignIn}
            endBack={endGmailBack}
            now={now}
          />
          <WhatsAppSection
            {...section}
            routes={data.whatsapp}
            failed={data.stateFailed.whatsapp && whatsappStatus === null}
          />
          <DiscordSection
            {...section}
            routes={data.discord}
            failed={data.stateFailed.discord && discordBots === null}
          />
          <TelegramSection
            {...section}
            routes={data.telegram}
            failed={data.stateFailed.telegram && telegramBot === undefined}
          />
        </div>
        {tab === "log" && (
          <div
            role="tabpanel"
            id={`${id}-panel-log`}
            aria-labelledby={`${id}-tab-log`}
          >
            <MessageLog
              filter={filter ?? "all"}
              setFilter={setFilter}
              lost={lost}
              sources={connected}
            />
          </div>
        )}
      </section>
    </div>
  );
}
