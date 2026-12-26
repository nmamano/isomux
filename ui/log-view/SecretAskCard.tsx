// An agent's request for a value, as an ask (server/secret-requests.ts): a
// secret, a variable or an MCP server (task c71cb60f), or a Discord bot
// token (task c92d60f4), whose save connects the bot. For a secret the
// member types the value in a masked field here, so it never enters the
// chat, and can edit the hosts. A request for an app has no hosts: the app
// reads the value from its environment. A variable's field is masked when
// its name is a key. For an MCP server the member sets the URL and the
// sign-in: OAuth, a secret of the target scope, or none; an OAuth save then
// starts the sign-in, as the Integrations page does. The server sends the ask only to the
// member who may answer it (the agent's manager or the member the request
// names, or an office owner for an office request). A member who answers
// another member's secret or variable (task 8956535e) can pick one of their
// own saved ones instead of typing it: the server copies it, with its own
// hosts, form and exchange. A save or a decline closes it; the typed value
// lives in this component's state only.

import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  knownValueRequest,
  type AskMemberWire,
  type SecretAskRequest,
} from "../../shared/types.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { useAppState, useDispatch } from "../store.tsx";
import { isModelKeySecretName } from "../../shared/secret-hosts.ts";
import { tokenHostOf } from "../integrations/ExchangeFields.tsx";
import { mcpServerHost } from "../../shared/mcp-servers.ts";
import { looksLikeKey } from "../integrations/VariablesSection.tsx";
import { useMcpErrorText } from "../integrations/McpSection.tsx";
import {
  DISCORD_CONNECT_ERROR,
  DiscordAppSteps,
  DiscordSteps,
  InviteLink,
} from "../integrations/DiscordSection.tsx";
import { DISCORD_BOTS_MAX } from "../../shared/discord.ts";
import {
  TELEGRAM_CONNECT_ERROR,
  TelegramSteps,
} from "../integrations/TelegramSection.tsx";
import { Choice } from "../integrations/kit.tsx";
import {
  startMcpSignIn,
  failMcpSignIn,
} from "../integrations/sign-in-return.ts";
import type { Target } from "../integrations/target.ts";
import { timeSince } from "../../shared/i18n/time.ts";
import {
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  filledSecondaryBtn,
} from "../components/dialog-styles.ts";
import { MaskedInput } from "../components/MaskedInput.tsx";
import { Data } from "../components/Data.tsx";
import { AskAboutButton } from "./AskAboutButton.tsx";
import { AskIdChip } from "./AskIdChip.tsx";
import { InlineMarkdown } from "../members-chat/InlineMarkdown.tsx";
import { noTranslate } from "../no-translate.ts";
import { outsideLinkFor } from "../../shared/office-links.ts";
import { OutsideLinkButton } from "./OutsideLink.tsx";

// The card's title, which the collapsed stack shows too. `users`: the
// members, for a pass-on card's new manager.
export function valueAskTitle(
  t: UiTranslator["t"],
  secret: SecretAskRequest,
  users: ReadonlyMap<string, { id: string; name: string }>,
): string {
  const { name } = secret;
  if (!knownValueRequest(secret))
    return t("cards.secretRequest.unsupportedTitle", { name });
  if (secret.kind === "variable")
    return t("cards.secretRequest.variableTitle", { name });
  if (secret.kind === "mcp-server")
    return t("cards.secretRequest.mcpServerTitle", { name });
  if (secret.kind === "discord-bot")
    return t("cards.secretRequest.discordBotTitle");
  if (secret.kind === "telegram-bot")
    return t("cards.secretRequest.telegramBotTitle");
  if (secret.kind === "pass-on")
    return t("cards.secretRequest.passOnTitle", {
      name,
      member: memberNameOf(users, secret.toUserId),
    });
  return t("cards.secretRequest.title", { name });
}

// A member's name by id (the users map is keyed by lowercase name), or the
// id when the member is gone.
function memberNameOf(
  users: ReadonlyMap<string, { id: string; name: string }>,
  userId: string,
): string {
  return [...users.values()].find((user) => user.id === userId)?.name ?? userId;
}

const hintStyle = {
  fontSize: 12,
  color: "var(--text-secondary)",
  margin: "0 0 8px",
} as const;

export function SecretAskCard({
  entry,
  secret,
  isMobile,
  onFocusAgent,
  onChatAgent,
}: {
  entry: AskMemberWire;
  secret: SecretAskRequest;
  isMobile: boolean;
  onFocusAgent?: (agentId: string) => void;
  onChatAgent?: (agentId: string) => void;
}) {
  const { t, rich, language } = useI18n();
  const dispatch = useDispatch();
  const { users, sessionContext } = useAppState();
  const [hosts, setHosts] = useState(secret.hosts.join("\n"));
  const [value, setValue] = useState("");
  const [url, setUrl] = useState(
    secret.kind === "mcp-server" ? (secret.url ?? "") : "",
  );
  const [picked, setPicked] = useState(
    secret.kind === "mcp-server" ? (secret.secret ?? "") : "",
  );
  // An MCP server's sign-in, from the agent's proposal.
  const [auth, setAuth] = useState<"oauth" | "saved" | "none">(
    secret.kind !== "mcp-server"
      ? "none"
      : secret.oauth
        ? "oauth"
        : secret.secret
          ? "saved"
          : "none",
  );
  // The target scope's secrets, for an MCP server's credential choice.
  const [choices, setChoices] = useState<{ name: string; hosts: string[] }[]>(
    [],
  );
  // The viewer's own saved secrets or variables, for a copy (task 8956535e):
  // names (and a secret's hosts) only, never a value. "" types a value.
  const [own, setOwn] = useState<{ name: string; hosts: string[] }[]>([]);
  const [copyFrom, setCopyFrom] = useState("");
  // The list arrived (or failed): the picker is drawn at once and enabled
  // then, so the card keeps its layout.
  const [ownLoaded, setOwnLoaded] = useState(false);
  // The typed value as the list arrives: a list never takes it away.
  const typed = useRef(value);
  useEffect(() => {
    typed.current = value;
  }, [value]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const app = secret.kind === undefined ? secret.app?.name : undefined;
  const host = mcpServerHost(url.trim());
  const mcpErrorText = useMcpErrorText(host);
  // The member whose connections get the value: the owner, else (an older
  // request) the member it is for.
  const ownerId = secret.ownerUserId ?? entry.memberUserId;
  // The users map is keyed by lowercase name.
  const ownerName = ownerId
    ? [...users.values()].find((user) => user.id === ownerId)?.name
    : undefined;
  const secretsPath =
    secret.scope === "office"
      ? "/api/office/secrets"
      : ownerName
        ? `/api/users/${encodeURIComponent(ownerName)}/secrets`
        : null;
  // Whose MCP servers, for the sign-in after an OAuth save.
  const target: Target | null =
    secret.scope === "office"
      ? { kind: "office" }
      : ownerName
        ? {
            kind: ownerId === sessionContext?.userId ? "self" : "member",
            username: ownerName,
          }
        : null;
  const isMcp = secret.kind === "mcp-server";
  const isPassOn = secret.kind === "pass-on";
  // Another member answers the manager's secret or variable: the owner gets
  // the value and can see it, and the viewer may copy one of their own.
  const viewerId = sessionContext?.userId;
  const viewerName = sessionContext?.username;
  const forOther =
    secret.scope === "personal" &&
    (secret.kind === undefined || secret.kind === "variable") &&
    !!ownerName &&
    !!viewerId &&
    viewerId !== ownerId;
  const ownPath =
    forOther && viewerName
      ? `/api/users/${encodeURIComponent(viewerName)}/${secret.kind === "variable" ? "env" : "secrets"}`
      : null;
  const copied = own.find((o) => o.name === copyFrom);
  const copying = copyFrom !== "" && copied !== undefined;
  // Secrets that list the URL's host (all of them while it has none), as on
  // the Integrations page. The proposed one stays a choice.
  const usable = choices
    .filter((choice) => !host || choice.hosts.includes(host))
    .map((choice) => choice.name);
  const secretChoices = [...new Set([...usable, ...(picked ? [picked] : [])])];
  const known = knownValueRequest(secret);
  useEffect(() => {
    if (!isMcp || !secretsPath) return;
    let alive = true;
    apiFetch<{ secrets?: { name: string; hosts: string[] }[] }>(
      "GET",
      secretsPath,
    )
      .then((result) => {
        if (alive)
          setChoices(
            (result?.secrets ?? []).map(({ name, hosts }) => ({
              name,
              hosts,
            })),
          );
      })
      // No list: the member can still save with no secret.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isMcp, secretsPath]);

  useEffect(() => {
    if (!ownPath) return;
    let alive = true;
    const isVariable = ownPath.endsWith("/env");
    apiFetch<{
      secrets?: { name: string; hosts: string[]; needsValue?: boolean }[];
      values?: Record<string, string>;
    }>("GET", ownPath)
      .then((result) => {
        if (!alive) return;
        // Names only: a variable's value never enters the card's state.
        const list = isVariable
          ? Object.keys(result?.values ?? {}).map((name) => ({
              name,
              hosts: [] as string[],
            }))
          : (result?.secrets ?? [])
              .filter((s) => !s.needsValue)
              .map(({ name, hosts }) => ({ name, hosts }));
        setOwn(list);
        setOwnLoaded(true);
        // A same-name one first, unless the member started typing.
        if (typed.current === "" && list.some((o) => o.name === secret.name))
          setCopyFrom(secret.name);
      })
      // No list: the member types the value.
      .catch(() => {
        if (alive) setOwnLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [ownPath, secret.name]);

  const since = timeSince(language, entry.createdAt);
  const age = since.kind === "now" ? t("common.justNow") : since.text;
  const base = `/api/agents/${encodeURIComponent(entry.agentId)}/secret-requests/${encodeURIComponent(secret.requestId)}`;

  function errorText(caught: unknown, kind: "save" | "decline"): ReactNode {
    if (kind === "save" && secret.kind === "mcp-server")
      return mcpErrorText(caught);
    if (kind === "save" && secret.kind === "discord-bot") {
      if (!(caught instanceof ApiError))
        return t("settings.secrets.saveFailed");
      if (caught.code === "forbidden")
        return t("cards.secretRequest.forbidden");
      if (caught.code === "bots_max")
        return t("integrations.discord.error.botsMax", {
          max: DISCORD_BOTS_MAX,
        });
      const key = DISCORD_CONNECT_ERROR[caught.code];
      return key ? t(key) : t("settings.secrets.saveFailed");
    }
    if (kind === "save" && secret.kind === "telegram-bot") {
      if (!(caught instanceof ApiError))
        return t("settings.secrets.saveFailed");
      if (caught.code === "forbidden")
        return t("cards.secretRequest.forbidden");
      const key = TELEGRAM_CONNECT_ERROR[caught.code];
      return key ? t(key) : t("settings.secrets.saveFailed");
    }
    if (
      kind === "save" &&
      caught instanceof ApiError &&
      (caught.code === "secret_not_found" ||
        caught.code === "variable_not_found")
    )
      return t("cards.secretRequest.copyGone");
    if (kind === "save" && secret.kind === "variable")
      return caught instanceof ApiError && caught.code === "variable_exists"
        ? t("integrations.variables.exists")
        : caught instanceof ApiError && caught.code === "forbidden"
          ? t("cards.secretRequest.forbidden")
          : t("settings.env.saveFailed");
    const failed =
      kind === "save"
        ? t("settings.secrets.saveFailed")
        : t("cards.secretRequest.declineFailed");
    if (!(caught instanceof ApiError)) return failed;
    const detail = caught.detail ?? {};
    if (caught.code === "forbidden") return t("cards.secretRequest.forbidden");
    if (caught.code === "app_gone") return t("cards.secretRequest.appGone");
    if (caught.code === "secret_gone")
      return t("cards.secretRequest.passOnGone");
    if (caught.code === "host_not_allowed")
      return rich("settings.secrets.error.neverListed", {
        host: <Data>{typeof detail.host === "string" ? detail.host : ""}</Data>,
      });
    if (caught.code === "secret_exists")
      return t("settings.secrets.error.exists");
    if (caught.code === "invalid_secret") {
      if (detail.field === "value") return t("settings.secrets.error.value");
      if (detail.field === "hosts") return t("settings.secrets.error.hosts");
    }
    return failed;
  }

  function saveBody(): Record<string, unknown> {
    if (secret.kind === "pass-on") return {};
    // A copy keeps its own hosts, form and exchange: the name alone.
    if (copying) return { copyFrom };
    if (
      secret.kind === "variable" ||
      secret.kind === "discord-bot" ||
      secret.kind === "telegram-bot"
    )
      return { value: value.trim() };
    if (secret.kind === "mcp-server")
      return auth === "oauth"
        ? { url: url.trim(), secret: null, oauth: true }
        : {
            url: url.trim(),
            secret: auth === "saved" && picked !== "" ? picked : null,
          };
    return {
      value: value.trim(),
      ...(app
        ? {}
        : {
            hosts: hosts
              .split(/[\s,]+/)
              .map((host) => host.trim())
              .filter(Boolean),
          }),
    };
  }

  async function answer(kind: "save" | "decline") {
    setBusy(true);
    setError(null);
    try {
      if (kind === "save") await apiFetch("POST", `${base}/save`, saveBody());
      else await apiFetch("POST", `${base}/decline`);
      setValue("");
      dispatch({ type: "ask_removed", id: entry.id });
      // The save closed the ask, so the card can be gone by now: nothing
      // here waits on it. A sign-in that does not start sends the browser
      // to the Integrations page with the reason, where the server's row
      // shows it and offers the sign-in again.
      if (kind === "save" && isMcp && auth === "oauth" && target)
        startMcpSignIn(target, secret.name).catch((caught) => {
          failMcpSignIn(target, secret.name, caught);
        });
    } catch (caught) {
      // 404: the request closed elsewhere (another owner, the agent's
      // withdraw); the push removes it too.
      if (caught instanceof ApiError && caught.status === 404) {
        setValue("");
        dispatch({ type: "ask_removed", id: entry.id });
        return;
      }
      setError(errorText(caught, kind));
      setBusy(false);
    }
  }

  const form =
    secret.form.kind === "header"
      ? rich("settings.secrets.formHeaderNamed", {
          header: <Data>{secret.form.header}</Data>,
        })
      : secret.form.kind === "query"
        ? rich("settings.secrets.formQueryNamed", {
            param: <Data>{secret.form.param}</Data>,
          })
        : t("settings.secrets.formAuthorization");
  // A proposed token exchange: its address's host must stay in the hosts, so
  // the vouch below covers it.
  const tokenHost =
    "exchange" in secret && secret.exchange
      ? tokenHostOf(secret.exchange.url)
      : null;
  const fontSize = isMobile ? 14 : 13;
  // Whose secrets or variables get the value, when that is not the viewer.
  const ownerLine =
    forOther && ownerName
      ? rich(
          secret.kind === "variable"
            ? "cards.secretRequest.variableForMember"
            : "cards.secretRequest.forMember",
          { member: <Data>{ownerName}</Data> },
        )
      : null;
  // The copy choice and, once picked, what the copy is.
  const copyPicker = forOther ? (
    <label style={{ display: "block", marginBottom: 8 }}>
      <span style={dialogLabel}>{t("cards.secretRequest.copyFrom")}</span>
      <select
        data-secret-copy-from=""
        value={copying ? copyFrom : ""}
        disabled={busy || !ownLoaded || own.length === 0}
        style={{ ...dialogInput, fontFamily: "monospace" }}
        onChange={(event) => setCopyFrom(event.target.value)}
      >
        <option value="">{t("cards.secretRequest.copyNone")}</option>
        {own.map((o) => (
          <option key={o.name} value={o.name}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  ) : null;
  const copyHint = copied ? (
    <p style={hintStyle}>
      {rich("cards.secretRequest.copyHint", {
        name: <Data>{copied.name}</Data>,
      })}
      {!app && copied.hosts.length > 0 && (
        <>
          {" "}
          {rich("cards.secretRequest.copyHosts", {
            hosts: <Data>{copied.hosts.join(", ")}</Data>,
          })}
        </>
      )}
    </p>
  ) : null;

  return (
    <div
      data-ask={entry.id}
      data-secret-request={secret.requestId}
      style={{
        padding: isMobile ? "9px 10px 10px 11px" : "8px 10px 9px 11px",
        borderRadius: 8,
        background: "var(--bg-subtle)",
        border: "1px solid var(--border-light)",
        borderLeft: "3px solid var(--orange)",
        marginBottom: 6,
        fontFamily: "var(--font-ui)",
        fontSize,
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontWeight: 650,
            color: "var(--text-primary)",
            marginBottom: 4,
            overflowWrap: "break-word",
          }}
        >
          {valueAskTitle(t, secret, users)}
        </div>
        {!isMobile && <AskIdChip id={entry.id} isMobile={isMobile} />}
        {/* On mobile the id goes under the age, so the title keeps its
            width. */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            flexShrink: 0,
          }}
        >
          <span
            style={{ color: "var(--text-ghost)", fontSize: isMobile ? 12 : 11 }}
          >
            {age}
          </span>
          {isMobile && <AskIdChip id={entry.id} isMobile={isMobile} />}
        </div>
      </div>
      <p style={hintStyle} {...noTranslate()}>
        <InlineMarkdown content={secret.reason} code colors />
      </p>
      {outsideLinkFor(secret.link) && (
        <div style={{ margin: "0 0 8px" }}>
          <OutsideLinkButton link={secret.link} style={filledSecondaryBtn} />
        </div>
      )}
      {!known ? (
        // A kind from a later release: only the decline is offered here.
        <p style={hintStyle}>{t("cards.secretRequest.unsupported")}</p>
      ) : secret.kind === "pass-on" ? (
        // The previous manager's consent (task 65bfe3a8): no value to type,
        // the server copies theirs.
        <p style={hintStyle}>
          {rich("cards.secretRequest.passOnHint", {
            member: <Data>{memberNameOf(users, secret.toUserId)}</Data>,
            app: <Data>{secret.app.name}</Data>,
          })}
        </p>
      ) : secret.kind === "variable" ? (
        <>
          <p style={hintStyle}>
            {ownerLine ??
              (secret.scope === "office"
                ? t("cards.secretRequest.variableOffice")
                : t("cards.secretRequest.variablePersonal"))}
          </p>
          {copyPicker}
          {copying ? (
            copyHint
          ) : (
            <label style={{ display: "block", marginBottom: 8 }}>
              <span style={dialogLabel}>{t("settings.secrets.value")}</span>
              {isModelKeySecretName(secret.name) ||
              looksLikeKey(secret.name) ? (
                <MaskedInput
                  value={value}
                  placeholder={t("settings.secrets.valuePlaceholder")}
                  style={dialogInput}
                  onChange={(event) => setValue(event.target.value)}
                />
              ) : (
                <input
                  type="text"
                  value={value}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                  style={dialogInput}
                  onChange={(event) => setValue(event.target.value)}
                />
              )}
            </label>
          )}
          <p style={hintStyle}>{t("cards.secretRequest.variableHint")}</p>
        </>
      ) : secret.kind === "discord-bot" ? (
        <>
          <p style={hintStyle}>
            {secret.applicationId ? (
              <DiscordAppSteps applicationId={secret.applicationId} />
            ) : (
              <DiscordSteps />
            )}
          </p>
          <label style={{ display: "block", marginBottom: 8 }}>
            <span style={dialogLabel}>{t("integrations.discord.token")}</span>
            <MaskedInput
              value={value}
              style={dialogInput}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <p style={hintStyle}>{t("cards.secretRequest.discordBotHint")}</p>
          {secret.applicationId && (
            // The member can add the bot before the save closes the card.
            <div style={{ margin: "0 0 8px" }}>
              <InviteLink botId={secret.applicationId} />
            </div>
          )}
        </>
      ) : secret.kind === "telegram-bot" ? (
        <>
          <p style={hintStyle}>
            <TelegramSteps />
          </p>
          <label style={{ display: "block", marginBottom: 8 }}>
            <span style={dialogLabel}>{t("integrations.discord.token")}</span>
            <MaskedInput
              value={value}
              style={dialogInput}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <p style={hintStyle}>{t("cards.secretRequest.discordBotHint")}</p>
        </>
      ) : secret.kind === "mcp-server" ? (
        <>
          <p style={hintStyle}>
            {secret.scope === "office"
              ? t("cards.secretRequest.mcpServerOffice")
              : t("cards.secretRequest.mcpServerPersonal")}
          </p>
          <label style={{ display: "block", marginBottom: 4 }}>
            <span style={dialogLabel}>{t("integrations.mcp.url")}</span>
            <input
              type="text"
              value={url}
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              placeholder="https://mcp.example.com/mcp"
              style={{ ...dialogInput, fontFamily: "monospace" }}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <div style={{ marginBottom: 8 }}>
            <span style={dialogLabel}>{t("integrations.mcp.auth")}</span>
            <Choice
              label={t("integrations.mcp.auth")}
              value={auth}
              onChange={setAuth}
              options={[
                { value: "oauth", label: t("integrations.mcp.authOauth") },
                ...(secretChoices.length > 0
                  ? [
                      {
                        value: "saved" as const,
                        label: t("integrations.mcp.authSaved"),
                      },
                    ]
                  : []),
                { value: "none", label: t("integrations.mcp.authNone") },
              ]}
            />
          </div>
          {auth === "oauth" && (
            <p style={hintStyle}>{t("integrations.mcp.oauthHint")}</p>
          )}
          {auth === "saved" && (
            <label style={{ display: "block", marginBottom: 8 }}>
              <span style={dialogLabel}>
                {t("integrations.mcp.savedSecret")}
              </span>
              <select
                value={picked}
                disabled={busy}
                style={{ ...dialogInput, fontFamily: "monospace" }}
                onChange={(event) => setPicked(event.target.value)}
              >
                <option value="" disabled hidden>
                  {t("integrations.mcp.pickSecret")}
                </option>
                {secretChoices.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <span style={{ ...hintStyle, display: "block", marginTop: 4 }}>
                {t("cards.secretRequest.mcpServerSecretHint")}
              </span>
            </label>
          )}
          <p style={hintStyle}>{t("cards.secretRequest.mcpServerHint")}</p>
        </>
      ) : (
        <>
          {app ? (
            <p style={hintStyle}>
              {secret.scope === "office"
                ? rich("cards.secretRequest.appOffice", {
                    app: <Data>{app}</Data>,
                  })
                : forOther && ownerName
                  ? rich("cards.secretRequest.appForMember", {
                      app: <Data>{app}</Data>,
                      member: <Data>{ownerName}</Data>,
                    })
                  : rich("cards.secretRequest.app", {
                      app: <Data>{app}</Data>,
                    })}
            </p>
          ) : copying ? (
            <p style={hintStyle}>{ownerLine}</p>
          ) : (
            <>
              <p style={hintStyle}>
                {ownerLine ??
                  (secret.scope === "office"
                    ? t("cards.secretRequest.office")
                    : t("cards.secretRequest.personal"))}{" "}
                {form}
                {tokenHost && (
                  <span data-secret-request-exchange="">
                    {" "}
                    {rich("cards.secretRequest.exchange", {
                      host: <Data>{tokenHost}</Data>,
                    })}
                  </span>
                )}
              </p>
              <label style={{ display: "block", marginBottom: 4 }}>
                <span style={dialogLabel}>{t("settings.secrets.hosts")}</span>
                <textarea
                  rows={Math.min(4, Math.max(2, secret.hosts.length))}
                  spellCheck={false}
                  value={hosts}
                  disabled={busy}
                  style={{
                    ...dialogInput,
                    fontFamily: "monospace",
                    resize: "vertical",
                  }}
                  onChange={(event) => setHosts(event.target.value)}
                />
              </label>
              <p style={hintStyle}>{t("settings.secrets.vouch")}</p>
            </>
          )}
          {copyPicker}
          {copying ? (
            copyHint
          ) : (
            <label style={{ display: "block", marginBottom: 8 }}>
              <span style={dialogLabel}>{t("settings.secrets.value")}</span>
              <MaskedInput
                value={value}
                placeholder={t("settings.secrets.valuePlaceholder")}
                style={dialogInput}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
          )}
          <p style={hintStyle}>
            {t(
              app ? "cards.secretRequest.appHint" : "cards.secretRequest.hint",
            )}
          </p>
        </>
      )}
      {error && (
        <p role="alert" style={{ ...hintStyle, color: "var(--red-text)" }}>
          {error}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {known && (
          <button
            type="button"
            style={dialogSaveBtn}
            disabled={
              busy ||
              (isMcp
                ? url.trim() === "" || (auth === "saved" && picked === "")
                : !isPassOn && !copying && value.trim() === "")
            }
            onClick={() => void answer("save")}
          >
            {busy
              ? t("common.saving")
              : isMcp && auth === "oauth" && target
                ? t("integrations.mcp.saveAndSignIn")
                : isPassOn
                  ? t("cards.secretRequest.passOn")
                  : t("cards.secretRequest.save")}
          </button>
        )}
        <button
          type="button"
          style={filledSecondaryBtn}
          disabled={busy}
          onClick={() => void answer("decline")}
        >
          {t("cards.secretRequest.decline")}
        </button>
        <AskAboutButton
          entry={entry}
          style={filledSecondaryBtn}
          disabled={busy}
          onFocusAgent={onFocusAgent}
          onChatAgent={onChatAgent}
        />
      </div>
    </div>
  );
}
