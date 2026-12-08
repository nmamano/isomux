// The Telegram card of the Integrations Messaging tab (task efd4f9dd): the
// member connects their own bot by token and routes a chat the bot has seen
// to one of their agents. Only the viewer's own. The bot comes from GET
// /api/telegram, then live from the telegram_status event; while a read is
// out, the card holds the layout this device last saw.
//
// A token lives only in the connect form's own state until its POST, and is
// cleared after it whatever the answer: never in the store, the held layout
// or a log. The chats the bot has seen are read when the card opens and when
// the route form opens.

import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { getTelegramLayout, setTelegramLayout } from "../device-settings.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import {
  TELEGRAM_PREFIX_MAX,
  TELEGRAM_ROUTE_NAME_MAX,
  type TelegramBot,
  type TelegramBotReason,
  type TelegramBotStatus,
  type TelegramChatSeen,
  type TelegramReplyMode,
  type TelegramRoute,
  type TelegramRouteProblem,
  type TelegramRouteCreateReq,
  type TelegramRouteUpdateReq,
} from "../../shared/telegram.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { groupAgentsByRoom } from "../agent-groups.ts";
import { AgentOptions } from "../components/AgentOptions.tsx";
import {
  AddRow,
  Btn,
  Choice,
  Empty,
  Field,
  FormButtons,
  ItemRow,
  Logo,
  Pill,
  Placeholder,
  errorText,
  flatCard,
  hintText,
  input,
} from "./kit.tsx";
import { armedConfirmLook } from "../components/dialog-styles.ts";

const REASON: Record<TelegramBotReason, PlainMessageKey> = {
  token_refused: "integrations.telegram.reason.tokenRefused",
  conflict: "integrations.telegram.reason.conflict",
  crash_loop: "integrations.discord.reason.crashLoop",
};

const STATE: Record<TelegramBotStatus["state"], PlainMessageKey> = {
  connected: "integrations.discord.state.connected",
  connecting: "integrations.discord.state.connecting",
  dead: "integrations.discord.state.dead",
};

const STATE_TONE = {
  connected: "green",
  connecting: "neutral",
  dead: "red",
} as const;

// Why a route no longer delivers: the same words as a WhatsApp row and a
// Discord route.
const DEAD: Record<TelegramRouteProblem, PlainMessageKey> = {
  agent_gone: "integrations.whatsapp.rows.dead.agentGone",
  agent_not_yours: "integrations.whatsapp.rows.dead.agentNotYours",
  agent_chat_only: "integrations.whatsapp.rows.dead.agentChatOnly",
  agent_out_of_rooms: "integrations.whatsapp.rows.dead.agentOutOfRooms",
};

const REPLIES: Record<TelegramReplyMode, PlainMessageKey> = {
  bot: "integrations.discord.routes.replies.bot",
  read: "integrations.discord.routes.replies.read",
  ask: "integrations.discord.routes.replies.ask",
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

// The token form. `onCancel` absent: the form of a member with no bot, which
// stays.
function ConnectForm({
  onConnected,
  onCancel,
}: {
  onConnected: (bot: TelegramBot) => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  async function connect() {
    const sent = token.trim();
    setToken("");
    setBusy(true);
    setError(null);
    try {
      onConnected(
        await apiFetch<TelegramBot>("POST", "/api/telegram", { token: sent }),
      );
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
        {onCancel && (
          <Btn
            disabled={busy}
            onClick={() => {
              setToken("");
              onCancel();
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

export function TelegramSection() {
  const { t } = useI18n();
  const { telegramBot: bot } = useAppState();
  const dispatch = useDispatch();
  const environmentWrite = useCan("environment", "write");
  const [routes, setRoutes] = useState<TelegramRoute[] | null>(null);
  const [routesFailed, setRoutesFailed] = useState(false);
  const [chats, setChats] = useState<TelegramChatSeen[]>([]);
  const [error, setError] = useState<PlainMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // The token form behind a Connect again.
  const [connectOpen, setConnectOpen] = useState(false);
  const [held] = useState(getTelegramLayout);
  // Disconnect removes the bot, its routes and its chats, with no Undo: it
  // asks first.
  const disconnectStep = useConfirmStep();

  const show = (next: TelegramBot | null) =>
    dispatch({ type: "telegram_status", bot: next });

  const readChats = () =>
    apiFetch<TelegramChatSeen[]>("GET", "/api/telegram/chats")
      .then(setChats)
      .catch(() => {});

  const loadRoutes = () =>
    apiFetch<TelegramRoute[]>("GET", "/api/telegram/routes")
      .then((list) => {
        setRoutes(list);
        setRoutesFailed(false);
      })
      .catch(() => {
        setRoutesFailed(true);
        setError("integrations.whatsapp.error.failed");
      });

  useEffect(() => {
    apiFetch<TelegramBot | null>("GET", "/api/telegram")
      .then(show)
      .catch(() => setError("integrations.whatsapp.error.failed"));
    void loadRoutes();
    void readChats();
    // Once, on mount; the event keeps the bot current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each answer: the next load holds this layout.
  useEffect(() => {
    if (bot !== undefined && routes)
      setTelegramLayout({ bot: bot !== null, rows: bot ? routes.length : 0 });
  }, [bot, routes]);

  function connected(next: TelegramBot) {
    show(next);
    setConnectOpen(false);
  }

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("DELETE", "/api/telegram");
      show(null);
      // The server removed the routes and the chats with the bot.
      setRoutes([]);
      setChats([]);
    } catch {
      setError("integrations.whatsapp.error.failed");
    } finally {
      setBusy(false);
    }
  }

  const botRow = (b: TelegramBot | null) => (
    <ItemRow
      data-telegram-bot={b?.id ?? "held"}
      title={b ? b.name : <Placeholder />}
      detail={b ? `@${b.username}` : <Placeholder width="6em" />}
      status={
        b ? (
          <Pill
            tone={STATE_TONE[b.status.state]}
            data-telegram-bot-state={b.status.state}
          >
            {t(STATE[b.status.state])}
          </Pill>
        ) : (
          <Pill tone="neutral">
            <Placeholder width="4em" />
          </Pill>
        )
      }
      actions={
        environmentWrite && (
          <>
            {b?.status.state === "dead" && (
              <Btn
                small
                disabled={busy}
                onClick={() => setConnectOpen(true)}
                data-telegram-reconnect=""
              >
                {t("integrations.discord.reconnect")}
              </Btn>
            )}
            <Btn
              kind="danger"
              small
              disabled={busy || !b}
              onClick={() =>
                b && disconnectStep.confirm(b.id, () => void disconnect())
              }
              {...(b
                ? {
                    "data-telegram-disconnect": "",
                    confirmProps: disconnectStep.bind(b.id),
                  }
                : {})}
            >
              {t(
                b && disconnectStep.armed === b.id
                  ? "common.confirmQuestion"
                  : "integrations.discord.disconnect",
              )}
            </Btn>
          </>
        )
      }
    >
      {b?.status.state === "dead" && (
        <p
          data-telegram-bot-reason={b.status.reason}
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "6px 0 0",
          }}
        >
          {t(REASON[b.status.reason])}
        </p>
      )}
    </ItemRow>
  );

  return (
    <section
      data-integrations-card="telegram"
      style={flatCard}
      aria-busy={bot === undefined && !error}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          margin: "0 0 12px",
        }}
      >
        <Logo label="Telegram" />
        <span style={{ fontSize: 13, fontWeight: 600 }}>Telegram</span>
      </div>

      {bot === null && environmentWrite && (
        <ConnectForm onConnected={connected} />
      )}
      {bot && (
        <>
          {botRow(bot)}
          {environmentWrite && connectOpen && (
            <ConnectForm
              onConnected={connected}
              onCancel={() => setConnectOpen(false)}
            />
          )}
          <TelegramRoutes
            routes={routes}
            failed={routesFailed}
            chats={chats}
            heldRows={held.rows}
            onOpen={() => void readChats()}
            reload={loadRoutes}
          />
        </>
      )}
      {bot === undefined && !error && (
        // The layout this device last saw, until the bot answers.
        <Reserved dim>
          {held.bot ? (
            <>
              {botRow(null)}
              <TelegramRoutes
                routes={null}
                failed={false}
                chats={[]}
                heldRows={held.rows}
                onOpen={() => {}}
                reload={async () => {}}
              />
            </>
          ) : (
            environmentWrite && <ConnectForm onConnected={() => {}} />
          )}
        </Reserved>
      )}

      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t(error)}
        </p>
      )}
    </section>
  );
}

const heldRoute = (i: number): TelegramRoute => ({
  id: `held-${i}`,
  chat: "",
  name: "",
  agentId: "",
  createdAt: 0,
  replyMode: "ask",
});

// The member's routes. `routes` null: held rows until they answer, or
// nothing when their read `failed`.
function TelegramRoutes({
  routes,
  failed,
  chats,
  heldRows,
  onOpen,
  reload,
}: {
  routes: TelegramRoute[] | null;
  failed: boolean;
  chats: TelegramChatSeen[];
  heldRows: number;
  onOpen: () => void;
  reload: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { agents } = useAppState();
  const environmentWrite = useCan("environment", "write");
  // The form: closed, a new route, or the route it edits.
  const [form, setForm] = useState<"closed" | "add" | TelegramRoute>("closed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);
  // A deleted route has no Undo: Delete asks first.
  const deleteStep = useConfirmStep();

  const agentName = (id: string) =>
    agents.find((a) => a.id === id)?.name ?? null;

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("DELETE", `/api/telegram/routes/${id}`);
      await reload();
    } catch {
      setError("integrations.whatsapp.error.failed");
    } finally {
      setBusy(false);
    }
  }

  const open = (next: "add" | TelegramRoute) => {
    setError(null);
    setForm(next);
    onOpen();
  };

  const list = (shown: TelegramRoute[], held = false) => (
    <>
      {shown.length === 0 && (
        <Empty>{t("integrations.discord.routes.empty")}</Empty>
      )}
      {shown.map((r) => {
        const agent = agentName(r.agentId);
        return (
          <ItemRow
            key={r.id}
            data-telegram-route={r.id}
            title={held ? <Placeholder /> : r.name}
            detail={
              held ? (
                <Placeholder width="10em" />
              ) : (
                [
                  chats.find((c) => c.chat === r.chat)?.title ?? r.chat,
                  ...(agent ? [`→ ${agent}`] : []),
                ].join(" · ")
              )
            }
            status={
              !held &&
              (r.dead || r.replyMode !== "ask") && (
                <>
                  {r.replyMode !== "ask" && (
                    <Pill tone="orange" data-telegram-route-mode={r.replyMode}>
                      {r.replyMode === "read"
                        ? t(REPLIES.read)
                        : t("integrations.whatsapp.rows.direct")}
                    </Pill>
                  )}
                  {r.dead && (
                    <Pill tone="red" data-telegram-route-dead={r.dead}>
                      {t(DEAD[r.dead])}
                    </Pill>
                  )}
                </>
              )
            }
            actions={
              environmentWrite && (
                <>
                  <Btn
                    small
                    disabled={busy || held}
                    onClick={() => open(r)}
                    {...(held ? {} : { "data-telegram-route-edit": r.id })}
                  >
                    {t("common.edit")}
                  </Btn>
                  <Btn
                    small
                    disabled={busy || held}
                    onClick={() =>
                      deleteStep.confirm(r.id, () => void remove(r.id))
                    }
                    {...(held
                      ? {}
                      : {
                          "data-telegram-route-delete": r.id,
                          confirmProps: deleteStep.bind(r.id),
                        })}
                    style={
                      deleteStep.armed === r.id ? armedConfirmLook : undefined
                    }
                  >
                    {t(
                      deleteStep.armed === r.id
                        ? "common.confirmQuestion"
                        : "common.delete",
                    )}
                  </Btn>
                </>
              )
            }
          />
        );
      })}
    </>
  );
  const addRow = environmentWrite && (
    <AddRow
      label={t("integrations.discord.routes.add")}
      onClick={() => open("add")}
    />
  );
  const heldList = Array.from({ length: heldRows }, (_, i) => heldRoute(i));

  return (
    <div data-telegram-routes="" style={{ marginTop: 16 }}>
      <div style={{ fontSize: 12.5, fontWeight: 650 }}>
        {t("integrations.discord.routes.title")}
      </div>
      <p style={{ ...hintText, margin: "4px 0 8px" }}>
        {t("integrations.telegram.routes.hint")}
      </p>
      {routes === null
        ? !failed && (
            <Reserved dim>
              {list(heldList, true)}
              {addRow}
            </Reserved>
          )
        : list(routes)}
      {form !== "closed" && routes !== null ? (
        <RouteForm
          key={form === "add" ? "add" : form.id}
          editing={form === "add" ? null : form}
          routes={routes}
          chats={chats}
          onDone={async () => {
            await reload();
            setForm("closed");
          }}
          onCancel={() => setForm("closed")}
        />
      ) : (
        routes !== null && addRow
      )}
      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t(error)}
        </p>
      )}
    </div>
  );
}

const NONE = "";

// The Add form, or the Edit form of `editing`, whose chat is fixed.
function RouteForm({
  editing,
  routes,
  chats,
  onDone,
  onCancel,
}: {
  editing: TelegramRoute | null;
  routes: TelegramRoute[];
  chats: TelegramChatSeen[];
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const { agents, rooms, sessionContext } = useAppState();
  const selfId = sessionContext?.userId ?? null;
  // Agents that can reply, above Chat stop: the member's own, or any agent
  // for an office owner.
  const isOwner = sessionContext?.role === "owner";
  const mine = agents.filter(
    (a) =>
      selfId !== null &&
      (isOwner || a.userId === selfId) &&
      agentAccessOf(a) !== "chat",
  );
  const firstAgent =
    groupAgentsByRoom(mine, rooms).flatMap((g) => g.agents)[0]?.id ?? NONE;

  const [chat, setChat] = useState(editing?.chat ?? NONE);
  const [name, setName] = useState(editing?.name ?? "");
  // The name the last pick filled in: a later pick may replace it.
  const [autoName, setAutoName] = useState("");
  const [agentId, setAgentId] = useState(editing?.agentId ?? firstAgent);
  const [replyMode, setReplyMode] = useState<TelegramReplyMode>(
    editing?.replyMode ?? "ask",
  );
  const [prefix, setPrefix] = useState(editing?.prefix ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  const agent = mine.find((a) => a.id === agentId) ?? null;
  // The chats that have no route yet.
  const routed = new Set(routes.map((r) => r.chat));
  const free = chats.filter((c) => !routed.has(c.chat));

  const pickChat = (next: string) => {
    setChat(next);
    const title = (chats.find((c) => c.chat === next)?.title ?? "").slice(
      0,
      TELEGRAM_ROUTE_NAME_MAX,
    );
    if (name.trim() === "" || name === autoName) setName(title);
    setAutoName(title);
  };

  const ready =
    (editing !== null || chat !== NONE) && name.trim() !== "" && agent !== null;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        const update: TelegramRouteUpdateReq = {
          name,
          agentId,
          replyMode,
          prefix,
        };
        await apiFetch("PATCH", `/api/telegram/routes/${editing.id}`, update);
      } else {
        // A new route sends a setting only when it is not the default.
        const req: TelegramRouteCreateReq = {
          chat,
          name,
          agentId,
          ...(replyMode !== "ask" ? { replyMode } : {}),
          ...(prefix.trim() ? { prefix } : {}),
        };
        await apiFetch("POST", "/api/telegram/routes", req);
      }
      await onDone();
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
            {chats.find((c) => c.chat === editing.chat)?.title ?? editing.name}
          </span>
        </Field>
      ) : free.length === 0 ? (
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
      <Field label={t("integrations.discord.routes.replies")}>
        <div data-telegram-route-replies="">
          <Choice
            label={t("integrations.discord.routes.replies")}
            value={replyMode}
            onChange={setReplyMode}
            options={(["bot", "read", "ask"] as const).map((v) => ({
              value: v,
              label: t(REPLIES[v]),
            }))}
          />
        </div>
      </Field>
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
        onCancel={onCancel}
        onSave={save}
        saveLabel={t(
          editing ? "common.save" : "integrations.discord.routes.save",
        )}
      />
      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t(error)}
        </p>
      )}
    </form>
  );
}
