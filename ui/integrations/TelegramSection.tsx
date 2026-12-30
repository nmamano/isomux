// Telegram on the Messages page (task efd4f9dd): the member connects their own
// bot by token and routes a chat the bot has seen to one of their agents. Only
// the viewer's own. While a read is out, the card holds the layout this device
// last saw.
//
// A token lives only in the connect form's own state until its POST, and is
// cleared after it whatever the answer: never in the store, the held layout
// or a log. The chats the bot has seen are read when a route form opens.

import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { getTelegramLayout, setTelegramLayout } from "../device-settings.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import {
  TELEGRAM_APP,
  TELEGRAM_PREFIX_MAX,
  TELEGRAM_ROUTE_NAME_MAX,
  type TelegramBot,
  type TelegramBotReason,
  type TelegramChatSeen,
  type TelegramRoute,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../shared/telegram.ts";
import { messagingRight, type MessagingRight } from "../../shared/messaging.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { AgentOptions } from "../components/AgentOptions.tsx";
import {
  Btn,
  Empty,
  Field,
  FormButtons,
  errorText,
  flatCard,
  hintText,
  input,
} from "./kit.tsx";
import {
  AppName,
  ChatRow,
  ConfirmButton,
  REPLY_MODE,
  RightField,
  SourceChats,
  SourceFoot,
  SourceHead,
  useRouteAgents,
  type SectionProps,
} from "./message-parts.tsx";
import { botSource, sourceState, type Answer } from "./messages-data.ts";

export const TELEGRAM_REASON: Record<TelegramBotReason, PlainMessageKey> = {
  token_refused: "integrations.telegram.reason.tokenRefused",
  conflict: "integrations.telegram.reason.conflict",
  crash_loop: "integrations.discord.reason.crashLoop",
};

// A refused connect, by its code; any other failure is the generic line.
// The Telegram bot request card words a refused save with it too.
export const TELEGRAM_CONNECT_ERROR: Record<string, PlainMessageKey> = {
  telegram_token_refused: "integrations.telegram.error.tokenRefused",
  telegram_check_failed: "integrations.telegram.error.checkFailed",
  telegram_bot_taken: "integrations.discord.error.botTaken",
};

// Where the member makes the bot.
export const TELEGRAM_BOTFATHER_URL = "https://t.me/BotFather";

// The steps to make a bot, with BotFather linked. The connect form and the
// Telegram bot request card both show it.
export function TelegramSteps() {
  const { rich } = useI18n();
  return rich("integrations.telegram.steps", {
    link: (chunk) => (
      <a
        href={TELEGRAM_BOTFATHER_URL}
        target="_blank"
        rel="noreferrer"
        style={{ color: "var(--accent-text)" }}
      >
        {chunk}
      </a>
    ),
  });
}

// The token form. `onClose` absent: the form of a member with no bot, which
// stays.
export function TelegramConnectForm({ onClose }: { onClose?: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  async function connect() {
    const sent = token.trim();
    setToken("");
    setBusy(true);
    setError(null);
    try {
      const bot = await apiFetch<TelegramBot>("POST", "/api/telegram", {
        token: sent,
      });
      dispatch({ type: "telegram_status", bot });
      onClose?.();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError(
        TELEGRAM_CONNECT_ERROR[code] ??
          (code === "invalid_request"
            ? "integrations.telegram.error.tokenRefused"
            : "integrations.whatsapp.error.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      data-telegram-connect-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (token.trim() && !busy) void connect();
      }}
      style={{ marginTop: 4 }}
    >
      <Field label={t("integrations.discord.token")} hint={<TelegramSteps />}>
        <input
          type="password"
          name="telegramToken"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <div
        style={{
          display: "flex",
          gap: 8,
          marginTop: 10,
          flexWrap: "wrap",
          justifyContent: "flex-end",
        }}
      >
        {onClose && (
          <Btn
            disabled={busy}
            onClick={() => {
              setToken("");
              onClose();
            }}
            data-telegram-connect-cancel=""
          >
            {t("common.cancel")}
          </Btn>
        )}
        <Btn
          kind="primary"
          disabled={busy || !token.trim()}
          onClick={() => void connect()}
          data-telegram-connect=""
        >
          {t("integrations.discord.connect")}
        </Btn>
      </div>
      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t(error)}
        </p>
      )}
    </form>
  );
}

export function TelegramSection({
  routes,
  failed,
  paused,
  open,
  setOpen,
  known,
}: SectionProps & {
  routes: Answer<TelegramRoute[]>;
  // The state could not be read.
  failed: boolean;
}) {
  const { t } = useI18n();
  const { telegramBot: bot } = useAppState();
  const dispatch = useDispatch();
  const write = useCan("environment", "write");
  const [error, setError] = useState<PlainMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [held] = useState(getTelegramLayout);
  const rows = routes.value;

  // Each answer: the next load holds this layout.
  useEffect(() => {
    if (bot !== undefined && rows)
      setTelegramLayout({ bot: bot !== null, rows: bot ? rows.length : 0 });
  }, [bot, rows]);

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("DELETE", "/api/telegram");
      dispatch({ type: "telegram_status", bot: null });
      // The server removed the routes with the bot.
      await routes.read();
    } catch {
      setError("integrations.whatsapp.error.failed");
    } finally {
      setBusy(false);
    }
  }

  const id = bot ? `${TELEGRAM_APP}:${bot.id}` : null;
  const now = bot && botSource(bot);
  const info = id === null ? undefined : known(id);
  const botCard = (
    <>
      <SourceHead
        app="Telegram"
        source={
          bot && now && id !== null
            ? {
                id,
                who: `@${bot.username}`,
                state: sourceState(now, paused),
                since: now.since,
                lastAt: info?.lastAt,
              }
            : null
        }
        open={open}
        setOpen={setOpen}
        manage={
          write ? (
            <ConfirmButton
              id="telegram"
              filled
              label={t("integrations.discord.disconnect")}
              disabled={busy}
              onConfirm={() => void disconnect()}
              data-telegram-disconnect=""
            />
          ) : undefined
        }
      />
      <TelegramChats
        sourceId={id}
        routes={routes}
        heldRows={held.rows}
        others={info?.others}
        write={write}
        open={open}
        setOpen={setOpen}
      />
    </>
  );

  return (
    <section
      data-integrations-card="telegram"
      style={flatCard}
      aria-busy={bot === undefined && !failed}
    >
      {bot ? (
        botCard
      ) : bot === undefined && !failed && held.bot ? (
        // The layout this device last saw, until the bot answers.
        <Reserved dim>{botCard}</Reserved>
      ) : (
        <>
          <AppName app="Telegram" />
          {bot === null
            ? write && <TelegramConnectForm />
            : failed
              ? alertLine(t("integrations.whatsapp.error.failed"))
              : write && (
                  <Reserved dim>
                    <TelegramConnectForm />
                  </Reserved>
                )}
        </>
      )}
      {error && alertLine(t(error))}
    </section>
  );
}

const alertLine = (text: string) => (
  <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
    {text}
  </p>
);

// The chats that reach an agent. `sourceId` null: the card is held.
function TelegramChats({
  sourceId,
  routes,
  heldRows,
  others,
  write,
  open,
  setOpen,
}: {
  sourceId: string | null;
  routes: Answer<TelegramRoute[]>;
  heldRows: number;
  others?: number;
  write: boolean;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { agents } = useAppState();
  const list = sourceId === null ? null : routes.value;
  const autoHint = t("integrations.messages.autoHint");
  const adding = open?.kind === "add" && open.id === sourceId;
  const foot = (
    <SourceFoot
      sourceId={list ? sourceId : null}
      others={list ? others : undefined}
      write={write}
      setOpen={setOpen}
    />
  );
  return (
    <SourceChats>
      <div data-telegram-routes="">
        {list === null ? (
          routes.failed ? (
            alertLine(t("integrations.whatsapp.error.failed"))
          ) : (
            <Reserved dim>
              {heldRows === 0 && (
                <Empty>{t("integrations.whatsapp.rows.empty")}</Empty>
              )}
              {Array.from({ length: heldRows }, (_, i) => (
                <ChatRow
                  key={i}
                  chat={null}
                  write={write}
                  autoHint={autoHint}
                  shellWarning={null}
                />
              ))}
              {foot}
            </Reserved>
          )
        ) : (
          <>
            {list.length === 0 && (
              <Empty>{t("integrations.whatsapp.rows.empty")}</Empty>
            )}
            {list.map((r) => {
              const agent = agents.find((a) => a.id === r.agentId);
              return (
                <ChatRow
                  key={r.id}
                  data-telegram-route={r.id}
                  chat={{
                    id: r.id,
                    name: r.name,
                    agent: agent?.name ?? null,
                    more: [],
                    right: messagingRight(r),
                    dead: r.dead,
                  }}
                  write={write}
                  autoHint={autoHint}
                  shellWarning={
                    agent && !belowStandard(agentAccessOf(agent))
                      ? t("integrations.telegram.routes.shellWarning")
                      : null
                  }
                  onRight={async (right) => {
                    const update: TelegramRouteUpdateReq = {
                      replyMode: REPLY_MODE[right],
                    };
                    await apiFetch(
                      "PATCH",
                      `/api/telegram/routes/${r.id}`,
                      update,
                    );
                    await routes.read();
                  }}
                  editing={open?.kind === "edit" && open.id === r.id}
                  onEdit={() =>
                    setOpen(
                      open?.kind === "edit" && open.id === r.id
                        ? null
                        : { kind: "edit", id: r.id },
                    )
                  }
                  editHook={{ "data-telegram-route-edit": r.id }}
                >
                  <RouteForm
                    editing={r}
                    routes={list}
                    reload={routes.read}
                    onClose={() => setOpen(null)}
                  />
                </ChatRow>
              );
            })}
            {adding && write ? (
              <RouteForm
                editing={null}
                routes={list}
                reload={routes.read}
                onClose={() => setOpen(null)}
              />
            ) : (
              foot
            )}
          </>
        )}
      </div>
    </SourceChats>
  );
}

const NONE = "";

// The Add form, or the Edit form of `editing`, whose chat is fixed.
function RouteForm({
  editing,
  routes,
  reload,
  onClose,
}: {
  editing: TelegramRoute | null;
  routes: TelegramRoute[];
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { rooms } = useAppState();
  const { mine, start } = useRouteAgents();
  // The chats the bot has seen; null until they answer.
  const [chats, setChats] = useState<TelegramChatSeen[] | null>(null);
  useEffect(() => {
    apiFetch<TelegramChatSeen[]>("GET", "/api/telegram/chats")
      .then(setChats)
      .catch(() => setChats([]));
    // Once, when the form opens.
  }, []);

  const [chat, setChat] = useState(editing?.chat ?? NONE);
  const [name, setName] = useState(editing?.name ?? "");
  // The name the last pick filled in: a later pick may replace it.
  const [autoName, setAutoName] = useState("");
  const [agentId, setAgentId] = useState(() => start(editing?.agentId));
  const [right, setRight] = useState<MessagingRight>("read");
  const [prefix, setPrefix] = useState(editing?.prefix ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  const agent = mine.find((a) => a.id === agentId) ?? null;
  // The chats that have no route yet.
  const routed = new Set(routes.map((r) => r.chat));
  const free = (chats ?? []).filter((c) => !routed.has(c.chat));

  const pickChat = (next: string) => {
    setChat(next);
    const title = (chats?.find((c) => c.chat === next)?.title ?? "").slice(
      0,
      TELEGRAM_ROUTE_NAME_MAX,
    );
    if (name.trim() === "" || name === autoName) setName(title);
    setAutoName(title);
  };

  const ready =
    (editing !== null || chat !== NONE) && name.trim() !== "" && agent !== null;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      onClose();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 409
          ? "integrations.telegram.routes.error.taken"
          : "integrations.whatsapp.error.failed",
      );
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      if (editing) {
        const update: TelegramRouteUpdateReq = {
          name,
          agentId,
          prefix,
        };
        await apiFetch("PATCH", `/api/telegram/routes/${editing.id}`, update);
      } else {
        const req: TelegramRouteCreateReq = {
          chat,
          name,
          agentId,
          replyMode: REPLY_MODE[right],
          ...(prefix.trim() ? { prefix } : {}),
        };
        await apiFetch("POST", "/api/telegram/routes", req);
      }
    });

  return (
    <form
      data-telegram-route-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void save();
      }}
      style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 4 }}
    >
      {editing ? (
        <Field label={t("integrations.telegram.routes.chat")}>
          <span style={{ fontSize: 12.5 }}>
            {chats?.find((c) => c.chat === editing.chat)?.title ?? editing.name}
          </span>
        </Field>
      ) : chats !== null && free.length === 0 ? (
        <p
          data-telegram-no-chats=""
          style={{ ...hintText, margin: "12px 0 0" }}
        >
          {t("integrations.telegram.routes.noChats")}
        </p>
      ) : (
        <Field
          label={t("integrations.telegram.routes.chat")}
          hint={t("integrations.telegram.routes.privacyHint")}
        >
          <select
            name="telegramRouteChat"
            value={chat}
            onChange={(e) => pickChat(e.target.value)}
            style={{ ...input, width: "100%" }}
          >
            <option value={NONE} disabled hidden>
              {t("integrations.telegram.routes.chatPrompt")}
            </option>
            {free.map((c) => (
              <option key={c.chat} value={c.chat}>
                {c.title}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        label={t("integrations.whatsapp.rows.name")}
        hint={t("integrations.whatsapp.rows.nameHint")}
      >
        <input
          name="telegramRouteName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={TELEGRAM_ROUTE_NAME_MAX}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <Field label={t("integrations.whatsapp.rows.agent")}>
        {mine.length === 0 ? (
          <span style={hintText}>
            {t("integrations.whatsapp.rows.noAgents")}
          </span>
        ) : (
          <select
            name="telegramRouteAgent"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            style={{ ...input, width: "100%" }}
          >
            <AgentOptions agents={mine} rooms={rooms} />
          </select>
        )}
      </Field>
      {agent && !belowStandard(agentAccessOf(agent)) && (
        <p
          data-telegram-shell-warning=""
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "10px 0 0",
          }}
        >
          {t("integrations.telegram.routes.shellWarning")}
        </p>
      )}
      {!editing && (
        <RightField
          value={right}
          onChange={setRight}
          autoHint={t("integrations.messages.autoHint")}
        />
      )}
      <Field
        label={t("integrations.whatsapp.rows.prefix")}
        hint={t("integrations.whatsapp.rows.prefixHint")}
      >
        <input
          name="telegramRoutePrefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          maxLength={TELEGRAM_PREFIX_MAX}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <FormButtons
        ready={ready}
        busy={busy}
        onCancel={onClose}
        onSave={save}
        saveLabel={t(
          editing ? "common.save" : "integrations.whatsapp.rows.save",
        )}
        start={
          editing && (
            <ConfirmButton
              id={editing.id}
              label={t("common.delete")}
              disabled={busy}
              onConfirm={() =>
                void run(() =>
                  apiFetch("DELETE", `/api/telegram/routes/${editing.id}`),
                )
              }
              data-telegram-route-delete={editing.id}
            />
          )
        }
      />
      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t(error)}
        </p>
      )}
    </form>
  );
}
