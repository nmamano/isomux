// The parts that every app of the Messages page shares (task eea114cc): the
// head of a source, the row of a chat with the select of what its agent may
// do there, and the foot under a source's chats.

import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { armedConfirmLook } from "../components/dialog-styles.ts";
import { RIGHT_LABEL } from "../messaging-rights.ts";
import { noTranslate } from "../no-translate.ts";
import { groupAgentsByRoom } from "../agent-groups.ts";
import { agentAccessOf } from "../../shared/agent-access.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { sessionTime } from "../../shared/i18n/time.ts";
import type { MessagingRight } from "../../shared/messaging.ts";
import type { DiscordReplyMode } from "../../shared/discord.ts";
import type { WhatsAppRouteDead } from "../../shared/whatsapp.ts";
import type { AppSourceState, SourceState } from "./messages-data.ts";
import {
  Btn,
  Field,
  Logo,
  Pill,
  Placeholder,
  errorText,
  hintText,
  input,
  type Tone,
} from "./kit.tsx";

export const RIGHTS = ["read", "draft", "auto"] as const;
// A right as Discord and Telegram store it.
export const REPLY_MODE: Record<MessagingRight, DiscordReplyMode> = {
  read: "read",
  draft: "ask",
  auto: "bot",
};

// Why a route delivers nothing: the same kinds in each app.
export const DEAD_TEXT: Record<WhatsAppRouteDead, PlainMessageKey> = {
  agent_gone: "integrations.whatsapp.rows.dead.agentGone",
  agent_not_yours: "integrations.whatsapp.rows.dead.agentNotYours",
  agent_chat_only: "integrations.whatsapp.rows.dead.agentChatOnly",
  agent_out_of_rooms: "integrations.whatsapp.rows.dead.agentOutOfRooms",
};

// The one form that is open on the page. manage, connect and add name a
// source, edit a route.
export interface OpenForm {
  kind: "manage" | "connect" | "add" | "edit";
  id: string;
}

// What each app's section gets from the page.
export interface SectionProps {
  paused: boolean;
  open: OpenForm | null;
  setOpen: (next: OpenForm | null) => void;
  // From GET /api/messages/sources, by source id.
  known: (id: string) => { lastAt?: number; others?: number } | undefined;
}

// The name of an app that is not connected yet, over its form.
export function AppName({ app }: { app: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        margin: "0 0 12px",
      }}
    >
      <Logo label={app} />
      <span style={{ fontSize: 13, fontWeight: 600 }}>{app}</span>
    </div>
  );
}

// The agents that a chat can go to: above Chat stop, the member's own, or any
// agent for an office owner. `start`: the one a form opens on, the first
// choice of its picker (AgentOptions) when the route's own cannot take it.
export function useRouteAgents() {
  const { agents, rooms, sessionContext } = useAppState();
  const selfId = sessionContext?.userId ?? null;
  const isOwner = sessionContext?.role === "owner";
  const mine = agents.filter(
    (a) =>
      selfId !== null &&
      (isOwner || a.userId === selfId) &&
      agentAccessOf(a) !== "chat",
  );
  const first = groupAgentsByRoom(mine, rooms).flatMap((g) => g.agents)[0];
  return {
    mine,
    start: (agentId?: string) =>
      mine.some((a) => a.id === agentId) ? agentId! : (first?.id ?? ""),
  };
}

// The clock for today, else the day and the clock.
export function useWhen(): (at: number) => string {
  const { language } = useI18n();
  return (at) => sessionTime(language, at);
}

const STATE: Record<
  SourceState | AppSourceState,
  { tone: Tone; label: PlainMessageKey }
> = {
  connected: {
    tone: "green",
    label: "integrations.discord.state.connected",
  },
  connecting: {
    tone: "neutral",
    label: "integrations.discord.state.connecting",
  },
  lost: { tone: "red", label: "integrations.messages.state.lost" },
  dead: { tone: "red", label: "integrations.discord.state.dead" },
  paused: { tone: "orange", label: "integrations.messages.state.paused" },
  stopped: { tone: "neutral", label: "integrations.messages.state.stopped" },
  down: { tone: "red", label: "integrations.messages.state.down" },
  problem: { tone: "red", label: "integrations.messages.state.problem" },
  late: { tone: "orange", label: "integrations.messages.state.late" },
};

// One connection. `source` null: a held head, with bars; `app` null: that of
// an app that reports, whose name is not known yet. `manage`: what its Edit
// opens, under it.
export function SourceHead({
  app,
  source,
  manage,
  open,
  setOpen,
}: {
  app: string | null;
  source: {
    id: string;
    who: string;
    state: SourceState | AppSourceState;
    since?: number;
    // An app's newest report.
    reportedAt?: number;
    lastAt?: number;
  } | null;
  manage?: ReactNode;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  const when = useWhen();
  // On a phone each time takes a line of its own, under the row: beside the
  // pill and Edit, a time with its day wraps. A held head has a line for the
  // last message, and an app's one more for its report.
  const Time = isMobile ? "div" : "span";
  const managing = open?.kind === "manage" && open.id === source?.id;
  const down = source?.state === "lost" || source?.state === "dead";
  const times = source ? (
    <>
      {down && source.since !== undefined && (
        <Time data-message-source-since="">
          {!isMobile && " · "}
          {t("integrations.messages.noContact", {
            time: when(source.since),
          })}
        </Time>
      )}
      {source.reportedAt !== undefined && (
        <Time data-message-source-report="">
          {!isMobile && " · "}
          {t("integrations.messages.lastReport", {
            time: when(source.reportedAt),
          })}
        </Time>
      )}
      {source.lastAt !== undefined && (
        <Time data-message-source-last="">
          {!isMobile && " · "}
          {t("integrations.messages.lastMessage", {
            time: when(source.lastAt),
          })}
        </Time>
      )}
    </>
  ) : (
    <>
      <div>
        <Placeholder width="10em" />
      </div>
      {app === null && (
        <div>
          <Placeholder width="10em" />
        </div>
      )}
    </>
  );
  return (
    <div
      {...(source
        ? {
            "data-message-source": source.id,
            "data-message-source-state": source.state,
          }
        : {})}
      style={{ padding: "10px 2px" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Logo label={app ?? ""} />
        <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            {app === null ? (
              <Placeholder width="8em" />
            ) : (
              <span {...noTranslate()}>{app}</span>
            )}
          </div>
          <div style={{ ...hintText, fontSize: 11.5, marginTop: 2 }}>
            {source ? (
              <>
                <span {...noTranslate()}>{source.who}</span>
                {!isMobile && times}
              </>
            ) : (
              <Placeholder width={isMobile ? "8em" : "14em"} />
            )}
          </div>
        </div>
        {source ? (
          <Pill tone={STATE[source.state].tone}>
            {t(STATE[source.state].label)}
          </Pill>
        ) : (
          <Pill tone="neutral">
            <Placeholder width="4em" />
          </Pill>
        )}
        {manage !== undefined && (
          <Btn
            small
            disabled={!source}
            onClick={() =>
              source &&
              setOpen(managing ? null : { kind: "manage", id: source.id })
            }
            {...(source ? { "data-message-source-manage": source.id } : {})}
          >
            {t("common.edit")}
          </Btn>
        )}
      </div>
      {isMobile && (
        <div style={{ ...hintText, fontSize: 11.5, marginLeft: 38 }}>
          {times}
        </div>
      )}
      {managing && (
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            marginTop: 10,
          }}
        >
          {manage}
        </div>
      )}
    </div>
  );
}

// The chats of a source, set in under its head.
export function SourceChats({ children }: { children: ReactNode }) {
  const { isMobile } = useAppState();
  return <div style={{ marginLeft: isMobile ? 0 : 38 }}>{children}</div>;
}

// A button that ends something with no Undo: it asks first.
export function ConfirmButton({
  id,
  label,
  onConfirm,
  disabled,
  filled,
  ...data
}: {
  id: string;
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  // Red from the start; else only while it asks.
  filled?: boolean;
  [data: `data-${string}`]: string | undefined;
}) {
  const { t } = useI18n();
  const step = useConfirmStep();
  const armed = step.armed === id;
  return (
    <Btn
      small
      kind={filled ? "danger" : "secondary"}
      disabled={disabled}
      onClick={() => step.confirm(id, onConfirm)}
      confirmProps={step.bind(id)}
      style={armed && !filled ? armedConfirmLook : undefined}
      {...data}
    >
      {armed ? t("common.confirmQuestion") : label}
    </Btn>
  );
}

const selectLook = {
  ...input,
  width: 184,
  padding: "4px 8px",
  fontSize: 11.5,
} as const;

// One chat and its agent. `chat` null: a held row, with bars.
export function ChatRow({
  chat,
  write,
  editing,
  onEdit,
  editHook,
  onRight,
  autoHint,
  shellWarning,
  children,
  ...data
}: {
  chat: {
    id: string;
    name: string;
    // The agent, or null when it is gone.
    agent: string | null;
    // What else the row says: the place, the trigger.
    more: string[];
    right: MessagingRight;
    dead?: WhatsAppRouteDead;
  } | null;
  write: boolean;
  editing?: boolean;
  onEdit?: () => void;
  editHook?: Record<`data-${string}`, string>;
  // Saves another right. Rejects when it was not saved.
  onRight?: (right: MessagingRight) => Promise<void>;
  // What the confirmation of "Sends by itself" says.
  autoHint: string;
  shellWarning: string | null;
  // The Edit form.
  children?: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  // The confirmation of "Sends by itself" is open.
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function save(right: MessagingRight) {
    setBusy(true);
    setError(false);
    try {
      await onRight?.(right);
      setAsking(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const right = chat?.right ?? "read";
  return (
    <div
      {...(chat ? { "data-message-route": chat.id } : {})}
      {...data}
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
        <div
          style={{
            flex: isMobile ? "1 1 100%" : 1,
            minWidth: 0,
            overflowWrap: "anywhere",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            {chat ? (
              <span {...noTranslate()}>{chat.name}</span>
            ) : (
              <Placeholder />
            )}
          </div>
          <div style={{ ...hintText, fontSize: 11.5, marginTop: 2 }}>
            {chat ? (
              <>
                {chat.agent !== null && (
                  <span
                    {...noTranslate()}
                    style={{ color: "var(--text-primary)", fontWeight: 500 }}
                  >
                    → {chat.agent}
                  </span>
                )}
                {chat.more.length > 0 &&
                  `${chat.agent === null ? "" : " · "}${chat.more.join(" · ")}`}
                {/* The held row has this line too. A dead route's reason
                    takes its place. */}
                {chat.agent === null &&
                  chat.more.length === 0 &&
                  !chat.dead &&
                  "\u00a0"}
              </>
            ) : (
              <Placeholder width="10em" />
            )}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {write ? (
            <>
              <select
                {...(chat ? { "data-message-rights": chat.id } : {})}
                aria-label={t("integrations.messages.rightIn", {
                  chat: chat?.name ?? "",
                })}
                value={right}
                disabled={busy || !chat}
                onChange={(e) => {
                  const next = e.target.value as MessagingRight;
                  setError(false);
                  if (next === "auto") setAsking(true);
                  else {
                    setAsking(false);
                    void save(next);
                  }
                }}
                style={{
                  ...selectLook,
                  ...(right === "auto"
                    ? {
                        color: "var(--orange-text)",
                        border: "1px solid var(--orange-border)",
                        fontWeight: 600,
                      }
                    : {}),
                }}
              >
                {RIGHTS.map((r) => (
                  <option
                    key={r}
                    value={r}
                    style={{
                      color: "var(--text-primary)",
                      background: "var(--bg-base)",
                    }}
                  >
                    {t(RIGHT_LABEL[r])}
                  </option>
                ))}
              </select>
              <Btn
                small
                disabled={!chat}
                onClick={onEdit}
                {...(chat ? editHook : {})}
              >
                {t("common.edit")}
              </Btn>
            </>
          ) : (
            <span
              {...(chat ? { "data-message-rights": chat.id } : {})}
              style={{ fontSize: 11.5, color: "var(--text-dim)" }}
            >
              {t(RIGHT_LABEL[right])}
            </span>
          )}
        </div>
      </div>
      {chat?.dead && (
        <p
          data-message-route-dead={chat.dead}
          style={{ ...hintText, color: "var(--red-text)", margin: "6px 0 0" }}
        >
          {t(DEAD_TEXT[chat.dead])}
        </p>
      )}
      {chat && asking && (
        <div data-message-auto-confirm={chat.id} style={{ marginTop: 10 }}>
          <p style={{ ...hintText, color: "var(--orange-text)", margin: 0 }}>
            {shellWarning ? `${autoHint} ${shellWarning}` : autoHint}
          </p>
          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              marginTop: 10,
            }}
          >
            <Btn
              small
              disabled={busy}
              onClick={() => setAsking(false)}
              data-message-auto-no=""
            >
              {t("common.cancel")}
            </Btn>
            <Btn
              small
              kind="primary"
              disabled={busy}
              onClick={() => void save("auto")}
              data-message-auto-yes=""
            >
              {t("integrations.messages.autoYes")}
            </Btn>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" style={errorText}>
          {t("integrations.whatsapp.error.failed")}
        </p>
      )}
      {editing && children}
    </div>
  );
}

// The Add button under the chats, and how many chats have no agent.
export function SourceFoot({
  sourceId,
  others,
  write,
  setOpen,
}: {
  sourceId: string | null;
  others?: number;
  write: boolean;
  setOpen: SectionProps["setOpen"];
}) {
  const { t, tn } = useI18n();
  if (!write && !others) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        flexWrap: "wrap",
        borderTop: "1px solid var(--border-subtle)",
        padding: "10px 2px 4px",
      }}
    >
      {write && (
        <Btn
          small
          disabled={sourceId === null}
          onClick={() =>
            sourceId !== null && setOpen({ kind: "add", id: sourceId })
          }
          data-integrations-add=""
          {...(sourceId === null ? {} : { "data-message-add": sourceId })}
        >
          + {t("integrations.whatsapp.rows.add")}
        </Btn>
      )}
      {!!others && (
        <span data-message-others={String(others)} style={hintText}>
          {tn("integrations.messages.others", others)}
        </span>
      )}
    </div>
  );
}

// In the Add form: what the agent may do in the new chat.
export function RightField({
  value,
  onChange,
  autoHint,
}: {
  value: MessagingRight;
  onChange: (right: MessagingRight) => void;
  autoHint: string;
}) {
  const { t } = useI18n();
  return (
    <Field
      label={t("integrations.messages.startsAs")}
      hint={value === "auto" ? autoHint : undefined}
    >
      <select
        name="messageRight"
        value={value}
        onChange={(e) => onChange(e.target.value as MessagingRight)}
        style={{ ...input, width: "100%" }}
      >
        {RIGHTS.map((r) => (
          <option key={r} value={r}>
            {t(RIGHT_LABEL[r])}
          </option>
        ))}
      </select>
    </Field>
  );
}
