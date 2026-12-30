// Discord on the Messages page (task 7fd44c30, slice 3): the member connects
// their own bots by token, adds them to servers, and routes a channel, a
// category or a whole server to one of their agents. Only the viewer's own.
// Each bot is a connection of its own, with its routes under it. While a read
// is out, the card holds the layout this device last saw (task eeec205a).
//
// A token lives only in the connect form's own state until its POST, and is
// cleared after it whatever the answer: never in the store, the held layout
// or a log. Each bot's servers and channels are read when the card first sees
// the bot, at each event while the bot is connected, and when the route form
// opens.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { getDiscordLayout, setDiscordLayout } from "../device-settings.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import {
  DISCORD_APP,
  DISCORD_BOTS_MAX,
  discordInviteUrl,
  type DiscordBot,
  type DiscordBotReason,
  type DiscordChannelSeen,
  type DiscordGuildSeen,
  type DiscordRoute,
  type DiscordRouteCreateReq,
  type DiscordRouteScope,
  type DiscordRouteTrigger,
  type DiscordRouteUpdateReq,
} from "../../shared/discord.ts";
import { WHATSAPP_PREFIX_MAX } from "../../shared/whatsapp.ts";
import { messagingRight, type MessagingRight } from "../../shared/messaging.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { AgentOptions } from "../components/AgentOptions.tsx";
import {
  Btn,
  Choice,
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
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";

export const DISCORD_REASON: Record<DiscordBotReason, PlainMessageKey> = {
  token_invalid: "integrations.discord.reason.tokenInvalid",
  intent_off: "integrations.discord.reason.intentOff",
  crash_loop: "integrations.discord.reason.crashLoop",
};

// A refused connect, by its code; any other failure is the generic line
// (bots_max names the cap, so it is worded apart). The Discord bot request
// card words a refused save with it too.
export const DISCORD_CONNECT_ERROR: Record<string, PlainMessageKey> = {
  token_refused: "integrations.discord.error.tokenRefused",
  not_a_bot: "integrations.discord.error.notABot",
  check_failed: "integrations.discord.error.checkFailed",
  bot_taken: "integrations.discord.error.botTaken",
};

// Where the member makes the bot: the page that lists their applications.
export const DISCORD_PORTAL_URL = "https://discord.com/developers/applications";

// The steps to make a bot, with the portal linked (task eca94ddd). The
// connect form and the Discord bot request card both show it.
export function DiscordSteps() {
  const { rich } = useI18n();
  return rich("integrations.discord.steps", {
    link: (chunk) => (
      <a
        href={DISCORD_PORTAL_URL}
        target="_blank"
        rel="noreferrer"
        style={{ color: "var(--accent-text)" }}
      >
        {chunk}
      </a>
    ),
  });
}

// The steps when the agent made the application in the member's browser
// (task f242899f): the member resets and copies the token on its Bot page.
export function DiscordAppSteps({ applicationId }: { applicationId: string }) {
  const { rich } = useI18n();
  return rich("cards.secretRequest.discordBotAppSteps", {
    link: (chunk) => (
      <a
        href={`${DISCORD_PORTAL_URL}/${applicationId}/bot`}
        target="_blank"
        rel="noreferrer"
        style={{ color: "var(--accent-text)" }}
      >
        {chunk}
      </a>
    ),
  });
}

const TRIGGER: Record<DiscordRouteTrigger, PlainMessageKey> = {
  mention: "integrations.discord.routes.trigger.mention",
  all: "integrations.discord.routes.trigger.all",
};

const SCOPE: Record<DiscordRouteScope, PlainMessageKey> = {
  channel: "integrations.discord.routes.scope.channel",
  category: "integrations.discord.routes.scope.category",
  server: "integrations.discord.routes.scope.server",
};

const checkLabel = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 12,
  color: "var(--text-primary)",
  marginTop: 12,
} as const;

const linkButton = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--accent-text)",
  textDecoration: "none",
  padding: "3px 8px",
  border: secondaryBorder,
  background: secondaryFill,
  borderRadius: 6,
  whiteSpace: "nowrap",
} as const;

// A bot's servers as the card last read them: undefined before the first
// answer, null when the bot is not connected yet (404).
type GuildsByBot = Record<string, DiscordGuildSeen[] | null | undefined>;

export function InviteLink({ botId }: { botId: string }) {
  const { t } = useI18n();
  return (
    <a
      href={discordInviteUrl(botId)}
      target="_blank"
      rel="noreferrer"
      data-discord-invite={botId}
      style={linkButton}
    >
      {t("integrations.discord.invite")}
    </a>
  );
}

// The token form. `onClose` absent: the form of a member with no bot, which
// stays.
export function DiscordConnectForm({ onClose }: { onClose?: () => void }) {
  const { t } = useI18n();
  const { discordBots } = useAppState();
  const dispatch = useDispatch();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | "bots_max" | null>(null);

  async function connect() {
    const sent = token;
    setToken("");
    setBusy(true);
    setError(null);
    try {
      const bot = await apiFetch<DiscordBot>("POST", "/api/discord/bots", {
        token: sent,
      });
      const bots = discordBots ?? [];
      dispatch({
        type: "discord_status",
        bots: bots.some((b) => b.id === bot.id)
          ? bots.map((b) => (b.id === bot.id ? bot : b))
          : [...bots, bot],
      });
      onClose?.();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError(
        code === "bots_max"
          ? "bots_max"
          : (DISCORD_CONNECT_ERROR[code] ??
              "integrations.whatsapp.error.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      data-discord-connect-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (token.trim() && !busy) void connect();
      }}
      style={{ marginTop: 4 }}
    >
      <Field label={t("integrations.discord.token")} hint={<DiscordSteps />}>
        <input
          type="password"
          name="discordToken"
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
            data-discord-connect-cancel=""
          >
            {t("common.cancel")}
          </Btn>
        )}
        <Btn
          kind="primary"
          disabled={busy || !token.trim()}
          onClick={() => void connect()}
          data-discord-connect=""
        >
          {t("integrations.discord.connect")}
        </Btn>
      </div>
      {error && (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {error === "bots_max"
            ? t("integrations.discord.error.botsMax", { max: DISCORD_BOTS_MAX })
            : t(error)}
        </p>
      )}
    </form>
  );
}

const alertLine = (text: string) => (
  <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
    {text}
  </p>
);

export function DiscordSection({
  routes,
  failed,
  paused,
  open,
  setOpen,
  known,
}: SectionProps & {
  routes: Answer<DiscordRoute[]>;
  // The state could not be read.
  failed: boolean;
}) {
  const { t } = useI18n();
  const { discordBots: bots } = useAppState();
  const dispatch = useDispatch();
  const write = useCan("environment", "write");
  const [guilds, setGuilds] = useState<GuildsByBot>({});
  const [error, setError] = useState<PlainMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [held] = useState(getDiscordLayout);
  // The bots that the card has read the servers of, and per bot the number of
  // its newest read: only that one's answer counts.
  const reads = useRef(new Map<string, number>());
  const rows = routes.value;

  const readGuilds = (botId: string) => {
    const read = (reads.current.get(botId) ?? 0) + 1;
    reads.current.set(botId, read);
    const take = (list: DiscordGuildSeen[] | null) => {
      if (reads.current.get(botId) === read)
        setGuilds((g) => ({ ...g, [botId]: list }));
    };
    return apiFetch<DiscordGuildSeen[]>(
      "GET",
      `/api/discord/bots/${botId}/guilds`,
    ).then(take, () => take(null));
  };

  // A new bot, and each event of a connected one: the server sends one when
  // the bot's servers come or go.
  useEffect(() => {
    for (const b of bots ?? [])
      if (!reads.current.has(b.id) || b.status.state === "connected")
        void readGuilds(b.id);
  }, [bots]);

  // Each answer: the next load holds this many bots and routes.
  useEffect(() => {
    if (bots && rows)
      setDiscordLayout({
        bots: bots.length,
        rows: bots.length ? rows.length : 0,
      });
  }, [bots, rows]);

  async function disconnect(botId: string) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("DELETE", `/api/discord/bots/${botId}`);
      dispatch({
        type: "discord_status",
        bots: (bots ?? []).filter((b) => b.id !== botId),
      });
      // The server removed the bot's routes with it.
      await routes.read();
    } catch {
      setError("integrations.whatsapp.error.failed");
    } finally {
      setBusy(false);
    }
  }

  // `bot` null: a held card, with the rows of every bot under the first.
  const botCard = (bot: DiscordBot | null, i: number) => {
    const id = bot ? `${DISCORD_APP}:${bot.id}` : null;
    const now = bot && botSource(bot);
    const info = id === null ? undefined : known(id);
    return (
      <div
        key={bot?.id ?? `held-${i}`}
        {...(bot ? { "data-discord-bot": bot.id } : {})}
      >
        <SourceHead
          app="Discord"
          source={
            bot && now && id !== null
              ? {
                  id,
                  who: bot.name,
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
              <>
                {bot && bot.status.state !== "dead" && (
                  <InviteLink botId={bot.id} />
                )}
                {(bots?.length ?? 0) < DISCORD_BOTS_MAX && (
                  <Btn
                    small
                    onClick={() =>
                      setOpen({ kind: "connect", id: DISCORD_APP })
                    }
                    data-discord-connect-another=""
                  >
                    {t("integrations.discord.connectAnother")}
                  </Btn>
                )}
                {bot && (
                  <ConfirmButton
                    id={bot.id}
                    filled
                    label={t("integrations.discord.disconnect")}
                    disabled={busy}
                    onConfirm={() => void disconnect(bot.id)}
                    data-discord-disconnect={bot.id}
                  />
                )}
              </>
            ) : undefined
          }
        />
        <DiscordChats
          bot={bot}
          routes={routes}
          guilds={guilds}
          heldRows={i === 0 ? held.rows : 0}
          others={info?.others}
          write={write}
          readGuilds={readGuilds}
          open={open}
          setOpen={setOpen}
        />
      </div>
    );
  };
  const heldBots = !bots && !failed ? held.bots : 0;

  return (
    <section
      data-integrations-card="discord"
      style={flatCard}
      aria-busy={!bots && !failed}
    >
      {bots && bots.length > 0 ? (
        <>
          {bots.map(botCard)}
          {write && open?.kind === "connect" && open.id === DISCORD_APP && (
            <DiscordConnectForm onClose={() => setOpen(null)} />
          )}
        </>
      ) : heldBots > 0 ? (
        // The layout this device last saw, until the bots answer.
        <Reserved dim>
          {Array.from({ length: heldBots }, (_, i) => botCard(null, i))}
        </Reserved>
      ) : (
        <>
          <AppName app="Discord" />
          {bots
            ? write && <DiscordConnectForm />
            : failed
              ? alertLine(t("integrations.whatsapp.error.failed"))
              : write && (
                  <Reserved dim>
                    <DiscordConnectForm />
                  </Reserved>
                )}
        </>
      )}
      {error && alertLine(t(error))}
    </section>
  );
}

// "#general", "Category Talk", "Whole server": where a route listens, from
// its bot's servers; null when the bot does not know the place.
function usePlaceName() {
  const { t } = useI18n();
  return (route: DiscordRoute, guild: DiscordGuildSeen | undefined) => {
    if (!guild) return null;
    if (route.scope === "server") return t(SCOPE.server);
    const c = guild.channels.find((x) => x.id === route.targetId);
    if (!c) return null;
    return route.scope === "category"
      ? t("integrations.discord.routes.inCategory", { name: c.name })
      : `#${c.name}`;
  };
}

// The routes of one bot. `bot` null: the card is held.
function DiscordChats({
  bot,
  routes,
  guilds,
  heldRows,
  others,
  write,
  readGuilds,
  open,
  setOpen,
}: {
  bot: DiscordBot | null;
  routes: Answer<DiscordRoute[]>;
  guilds: GuildsByBot;
  heldRows: number;
  others?: number;
  write: boolean;
  readGuilds: (botId: string) => Promise<void>;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { agents } = useAppState();
  const placeName = usePlaceName();
  const sourceId = bot ? `${DISCORD_APP}:${bot.id}` : null;
  const list =
    bot && routes.value ? routes.value.filter((r) => r.botId === bot.id) : null;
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
      <div data-discord-routes="">
        {!bot || !list ? (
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
              const seen = guilds[r.botId];
              const guild = seen?.find((g) => g.id === r.guildId);
              const place = placeName(r, guild);
              return (
                <ChatRow
                  key={r.id}
                  data-discord-route={r.id}
                  chat={{
                    id: r.id,
                    name: r.name,
                    agent: agent?.name ?? null,
                    more: [
                      // The place, when the member named the route otherwise.
                      ...(place && place !== r.name && place !== `#${r.name}`
                        ? [place]
                        : []),
                      ...(guild && (seen?.length ?? 0) > 1 ? [guild.name] : []),
                      ...(r.trigger === "mention" ? [t(TRIGGER.mention)] : []),
                    ],
                    right: messagingRight(r),
                    dead: r.dead,
                  }}
                  write={write}
                  autoHint={autoHint}
                  shellWarning={
                    agent && !belowStandard(agentAccessOf(agent))
                      ? t("integrations.discord.routes.shellWarning")
                      : null
                  }
                  onRight={async (right) => {
                    const update: DiscordRouteUpdateReq = {
                      replyMode: REPLY_MODE[right],
                    };
                    await apiFetch(
                      "PATCH",
                      `/api/discord/routes/${r.id}`,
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
                  editHook={{ "data-discord-route-edit": r.id }}
                >
                  <RouteForm
                    editing={r}
                    botId={bot.id}
                    routes={list}
                    guilds={guilds}
                    readGuilds={readGuilds}
                    reload={routes.read}
                    onClose={() => setOpen(null)}
                  />
                </ChatRow>
              );
            })}
            {adding && write ? (
              <RouteForm
                editing={null}
                botId={bot.id}
                routes={list}
                guilds={guilds}
                readGuilds={readGuilds}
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

// The Add form of a bot, or the Edit form of `editing`, whose server and place
// are fixed.
function RouteForm({
  editing,
  botId,
  routes,
  guilds,
  readGuilds,
  reload,
  onClose,
}: {
  editing: DiscordRoute | null;
  botId: string;
  // The routes of this bot.
  routes: DiscordRoute[];
  guilds: GuildsByBot;
  readGuilds: (botId: string) => Promise<void>;
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { rooms } = useAppState();
  const placeName = usePlaceName();
  const { mine, start } = useRouteAgents();
  useEffect(() => {
    void readGuilds(botId);
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [pickedGuild, setGuildId] = useState(editing?.guildId ?? NONE);
  const [scope, setScope] = useState<DiscordRouteScope>(
    editing?.scope ?? "channel",
  );
  const [targetId, setTargetId] = useState(editing?.targetId ?? NONE);
  const [name, setName] = useState(editing?.name ?? "");
  // The name the last pick filled in: a later pick may replace it.
  const [autoName, setAutoName] = useState("");
  const [agentId, setAgentId] = useState(() => start(editing?.agentId));
  const [trigger, setTrigger] = useState<DiscordRouteTrigger>(
    editing?.trigger ?? "mention",
  );
  const [right, setRight] = useState<MessagingRight>("read");
  const [prefix, setPrefix] = useState(editing?.prefix ?? "");
  const [includeBots, setIncludeBots] = useState(editing?.includeBots === true);
  const [react, setReact] = useState(editing?.react === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  const seen = guilds[botId];
  // The only server is the pick.
  const guildId =
    pickedGuild === NONE && seen?.length === 1 ? seen[0].id : pickedGuild;
  const guild = seen?.find((g) => g.id === guildId);
  const agent = mine.find((a) => a.id === agentId) ?? null;
  // The places that have a route already.
  const routed = new Set(
    routes.filter((r) => r.scope === scope).map((r) => r.targetId),
  );
  const places: DiscordChannelSeen[] = (guild?.channels ?? []).filter(
    (c) =>
      !routed.has(c.id) &&
      (scope === "category"
        ? c.kind === "category"
        : c.kind === "text" || c.kind === "forum"),
  );
  const categories = (guild?.channels ?? []).filter(
    (c) => c.kind === "category",
  );

  const fill = (next: string) => {
    if (name.trim() === "" || name === autoName) setName(next);
    setAutoName(next);
  };
  // A server takes one route per bot.
  const serverRouted = (guild: string) =>
    routes.some((r) => r.scope === "server" && r.guildId === guild);
  const pickGuild = (next: string) => {
    setGuildId(next);
    setTargetId(NONE);
    if (scope !== "server") return;
    // Whole server on a server that has its route: back to a channel.
    if (serverRouted(next)) setScope("channel");
    else fill(seen?.find((g) => g.id === next)?.name ?? "");
  };
  const pickScope = (next: DiscordRouteScope) => {
    setScope(next);
    setTargetId(NONE);
    if (next === "server" && guild) fill(guild.name);
  };
  const pickTarget = (next: string) => {
    setTargetId(next);
    fill(guild?.channels.find((c) => c.id === next)?.name ?? "");
  };

  const placed =
    editing !== null ||
    (guild !== undefined && (scope === "server" || targetId !== NONE));
  const ready = placed && name.trim() !== "" && agent !== null;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.status : 0;
      setError(
        code === 409
          ? "integrations.discord.routes.error.taken"
          : "integrations.whatsapp.error.failed",
      );
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      if (editing) {
        const update: DiscordRouteUpdateReq = {
          name,
          agentId,
          trigger,
          prefix,
          includeBots,
          react,
        };
        await apiFetch("PATCH", `/api/discord/routes/${editing.id}`, update);
      } else {
        const req: DiscordRouteCreateReq = {
          botId,
          guildId,
          scope,
          targetId: scope === "server" ? guildId : targetId,
          name,
          agentId,
          ...(trigger !== "mention" ? { trigger } : {}),
          replyMode: REPLY_MODE[right],
          ...(prefix.trim() ? { prefix } : {}),
          ...(includeBots ? { includeBots: true } : {}),
          ...(react ? { react: true } : {}),
        };
        await apiFetch("POST", "/api/discord/routes", req);
      }
    });

  // Where the new route listens: the server and the place.
  const where = editing ? (
    <Field label={t("integrations.discord.routes.scope")}>
      <span style={{ fontSize: 12.5 }}>
        {[
          placeName(
            editing,
            guilds[editing.botId]?.find((g) => g.id === editing.guildId),
          ) ?? editing.name,
          guilds[editing.botId]?.find((g) => g.id === editing.guildId)?.name,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </Field>
  ) : (
    <>
      {seen === null ? (
        <p
          data-discord-not-connected=""
          style={{ ...hintText, margin: "12px 0 0" }}
        >
          {t("integrations.discord.routes.notConnected")}
        </p>
      ) : seen && seen.length === 0 ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginTop: 12,
          }}
        >
          <span style={hintText}>
            {t("integrations.discord.routes.noGuild")}
          </span>
          <InviteLink botId={botId} />
        </div>
      ) : (
        seen && (
          <>
            <Field label={t("integrations.discord.routes.guild")}>
              <select
                name="discordRouteGuild"
                value={guildId}
                onChange={(e) => pickGuild(e.target.value)}
                style={{ ...input, width: "100%" }}
              >
                <option value={NONE} disabled hidden>
                  {t("integrations.discord.routes.guildPrompt")}
                </option>
                {seen.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </Field>
            {guild && (
              <Field label={t("integrations.discord.routes.scope")}>
                <div data-discord-route-scope="">
                  <Choice
                    label={t("integrations.discord.routes.scope")}
                    value={scope}
                    onChange={pickScope}
                    options={(["channel", "category", "server"] as const)
                      .filter((v) => v !== "server" || !serverRouted(guildId))
                      .map((v) => ({ value: v, label: t(SCOPE[v]) }))}
                  />
                </div>
              </Field>
            )}
            {guild && scope !== "server" && (
              <Field label={t(SCOPE[scope])}>
                <select
                  name="discordRouteTarget"
                  value={targetId}
                  onChange={(e) => pickTarget(e.target.value)}
                  style={{ ...input, width: "100%" }}
                >
                  <option value={NONE} disabled hidden>
                    {t(
                      scope === "category"
                        ? "integrations.discord.routes.categoryPrompt"
                        : "integrations.discord.routes.channelPrompt",
                    )}
                  </option>
                  {scope === "category"
                    ? places.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))
                    : [null, ...categories].map((cat) => {
                        const inside = places.filter(
                          (c) => c.parentId === (cat?.id ?? null),
                        );
                        return (
                          inside.length > 0 && (
                            <optgroup
                              key={cat?.id ?? "none"}
                              label={
                                cat?.name ??
                                t("integrations.discord.routes.noCategory")
                              }
                            >
                              {inside.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.kind === "forum"
                                    ? t("integrations.discord.routes.forum", {
                                        name: c.name,
                                      })
                                    : c.name}
                                </option>
                              ))}
                            </optgroup>
                          )
                        );
                      })}
                </select>
              </Field>
            )}
          </>
        )
      )}
    </>
  );

  return (
    <form
      data-discord-route-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void save();
      }}
      style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 4 }}
    >
      {where}
      <Field
        label={t("integrations.whatsapp.rows.name")}
        hint={t("integrations.whatsapp.rows.nameHint")}
      >
        <input
          name="discordRouteName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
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
            name="discordRouteAgent"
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
          data-discord-shell-warning=""
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "10px 0 0",
          }}
        >
          {t("integrations.discord.routes.shellWarning")}
        </p>
      )}
      <Field label={t("integrations.discord.routes.trigger")}>
        <div data-discord-route-trigger="">
          <Choice
            label={t("integrations.discord.routes.trigger")}
            value={trigger}
            onChange={setTrigger}
            options={(["mention", "all"] as const).map((v) => ({
              value: v,
              label: t(TRIGGER[v]),
            }))}
          />
        </div>
      </Field>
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
          name="discordRoutePrefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          maxLength={WHATSAPP_PREFIX_MAX}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <label style={checkLabel}>
        <input
          type="checkbox"
          name="discordRouteIncludeBots"
          checked={includeBots}
          onChange={() => setIncludeBots(!includeBots)}
        />
        {t("integrations.discord.routes.includeBots")}
      </label>
      <label style={checkLabel}>
        <input
          type="checkbox"
          name="discordRouteReact"
          checked={react}
          onChange={() => setReact(!react)}
        />
        {t("integrations.discord.routes.react")}
      </label>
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
                  apiFetch("DELETE", `/api/discord/routes/${editing.id}`),
                )
              }
              data-discord-route-delete={editing.id}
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
