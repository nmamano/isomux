// The ask action cards on sign-in links, sessions, API tokens, secrets,
// Claude and Codex accounts, and devices with push.
import { Fragment } from "react";
import { CLOUD_NAME } from "../components/ClaudeCloudEntry.tsx";
import { Data } from "../components/Data.tsx";
import { TokenSendReachLine } from "../components/TokenSendReachLine.tsx";
import { noTranslate } from "../no-translate.ts";
import type {
  ApiTokenListRes,
  PushDevicesRes,
  SecretListRes,
} from "../../shared/contract-shapes.ts";
import type { ProviderAccountsWire } from "../../shared/types.ts";
import { pushDeviceMatches } from "../../shared/web-push.ts";
import {
  providerRemovalEffect,
  type ProviderRemovalEffect,
} from "../integrations/provider-use.ts";
import { formatSince } from "../components/access-shared.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { accessSummary, roomsSummary } from "../components/ApiTokensPane.tsx";
import type {
  ActionContext,
  ActionView,
  Step,
  Value,
} from "./ask-action-view.ts";

export function signInLinkView(
  ctx: ActionContext,
  s: Step<"sign-in-link">,
): ActionView {
  const { memberById, memberUserId, muted, t } = ctx;
  const member = memberById(s.userId);
  return {
    name: member?.name ?? s.userId,
    requested: { value: "link", label: t("asks.action.signInLink") },
    lines: [
      <div key="hint" style={muted}>
        {t(
          s.userId === memberUserId
            ? "asks.action.signInLinkHintSelf"
            : "asks.action.signInLinkHint",
        )}
      </div>,
    ],
    marks: {},
    gone: member ? null : t("asks.action.memberGone"),
  };
}

export function memberSessionsView(
  ctx: ActionContext,
  s: Step<"member-sessions">,
): ActionView {
  const {
    activeSessions,
    activeSessionsLoaded,
    memberById,
    memberUserId,
    muted,
    small,
    t,
    tn,
  } = ctx;
  const member = memberById(s.userId);
  const live = activeSessions.filter((v) => v.userId === s.userId).length;
  const here = s.userId === memberUserId;
  return {
    name: member?.name ?? s.userId,
    ...(activeSessionsLoaded
      ? {
          current: {
            value: String(live),
            label: tn("asks.action.devicesSignedIn", live),
          },
        }
      : {}),
    loading: !activeSessionsLoaded,
    requested: { value: "0", label: t("asks.action.signedOut") },
    lines: [
      <div key="hint" style={muted}>
        {t("asks.action.signOutHint")}
      </div>,
      here && (
        <div key="here" style={{ fontSize: small }}>
          {t("asks.action.signsYouOut")}
        </div>
      ),
    ],
    marks: here ? { "data-ask-action-signs-you-out": "" } : {},
    gone: member ? null : t("asks.action.memberGone"),
    goneDone: true,
  };
}

// One session, named as the Access pane shows it: its device, else its
// user agent, else its prefix.
export function sessionRevokeView(
  ctx: ActionContext,
  s: Step<"session-revoke">,
): ActionView {
  const {
    activeSessions,
    i18n,
    memberById,
    memberUserId,
    muted,
    rich,
    sessionContext,
    small,
    t,
  } = ctx;
  const member = memberById(s.userId);
  const session = activeSessions.find(
    (v) => v.userId === s.userId && v.sessionPrefix === s.sessionPrefix,
  );
  const name = session?.device || session?.userAgent || s.sessionPrefix;
  const here = sessionContext?.currentSessionPrefix === s.sessionPrefix;
  return {
    name,
    lines: [
      s.userId !== memberUserId && member && (
        <div key="owner" style={{ fontSize: small }}>
          {rich("asks.action.sessionOwner", {
            member: <Data>{member.name}</Data>,
          })}
        </div>
      ),
      name !== s.sessionPrefix && (
        <div
          key="prefix"
          {...noTranslate()}
          style={{ ...muted, fontFamily: "'JetBrains Mono', monospace" }}
        >
          {s.sessionPrefix}…
        </div>
      ),
      session && (
        <div key="times" style={muted}>
          {t("asks.action.sessionTimes", {
            lastSeen: formatSince(i18n, session.lastSeenAt),
            created: formatSince(i18n, session.createdAt),
          })}
        </div>
      ),
      here && (
        <div key="here" style={{ fontSize: small }}>
          {t("asks.action.signsYouOut")}
        </div>
      ),
    ],
    marks: here ? { "data-ask-action-signs-you-out": "" } : {},
    gone: member ? null : t("asks.action.memberGone"),
    goneDone: true,
  };
}

// A member's own list holds only their live links, so for a member who
// takes back their own, an expired link an owner could extend is not
// counted, though Apply removes it too.
export function linksRevokeView(
  ctx: ActionContext,
  s: Step<"sign-in-links-revoke">,
): ActionView {
  const { invitesList, invitesLoaded, memberById, t, tn } = ctx;
  const member = memberById(s.userId);
  const pending = member
    ? invitesList.filter((i) => i.username === member.name).length
    : 0;
  return {
    name: member?.name ?? s.userId,
    ...(invitesLoaded && member
      ? {
          current: {
            value: String(pending),
            label: tn("asks.action.unusedLinks", pending),
          },
        }
      : {}),
    loading: !invitesLoaded,
    requested: { value: "0", label: t("asks.action.linksTakenBack") },
    lines: [],
    marks: {},
    gone: member ? null : t("asks.action.memberGone"),
    goneDone: true,
  };
}

// The link's expiry now, from the owners' live invite list (task
// 8852553c). A link used, replaced or taken back is gone: nothing to
// extend. While the list loads, the expiry the step stored at the create
// stands in (task 8e61bf71), so the card does not move when the list
// comes: an open ask's link still has it, since the ask closes when the
// link's expiry passes it.
export function linkExtendView(
  ctx: ActionContext,
  s: Step<"sign-in-link-extend">,
): ActionView {
  const {
    drawnAt,
    invitesList,
    invitesLoaded,
    language,
    memberById,
    muted,
    t,
  } = ctx;
  const member = memberById(s.userId);
  const link = invitesList.find((i) => i.tokenPrefix === s.tokenPrefix);
  const expiry = (expiresAt: number, expired: boolean): Value => {
    const time = formatDateTime(language, expiresAt, "dateTime");
    return {
      value: String(expiresAt),
      label: expired
        ? t("asks.action.linkExpiredAt", { time })
        : t("asks.action.linkExpiresAt", { time }),
    };
  };
  const current = !invitesLoaded
    ? expiry(s.expiresAt, s.expiresAt < drawnAt)
    : link
      ? expiry(link.expiresAt, !!link.expired)
      : undefined;
  return {
    name: member?.name ?? s.userId,
    ...(current ? { current } : {}),
    requested: { value: "extended", label: t("asks.action.linkExtended") },
    lines: [
      <div key="hint" style={muted}>
        {t("asks.action.linkExtendHint")}
      </div>,
    ],
    marks: {},
    gone: !member
      ? t("asks.action.memberGone")
      : invitesLoaded && !link
        ? t("asks.action.linkGone")
        : null,
  };
}

export function apiTokenView(
  ctx: ActionContext,
  s: Step<"api-token">,
): ActionView {
  const { language, muted, rooms, t, tn } = ctx;
  return {
    name: s.name,
    requested: {
      value: String(s.expiresInDays),
      label:
        s.expiresInDays === null
          ? t("asks.action.tokenNeverExpires")
          : t("asks.action.tokenExpires", { days: s.expiresInDays }),
    },
    lines: [
      <div key="access" style={muted}>
        {t("settings.apiTokens.accessLine", {
          access: accessSummary(t, language, s.limits),
        })}
      </div>,
      <TokenSendReachLine key="reach" limits={s.limits} style={muted} />,
      <div key="rooms" style={muted}>
        {t("settings.apiTokens.roomsLine", {
          rooms: roomsSummary(t, tn, language, s.limits, rooms),
        })}
      </div>,
      <div key="hint" style={muted}>
        {t("asks.action.tokenHint")}
      </div>,
    ],
    marks: {},
    gone: null,
  };
}

export function apiTokenRevokeView(
  ctx: ActionContext,
  s: Step<"api-token-revoke">,
): ActionView {
  const { fetched, language, memberById, memberUserId, muted, rich, small, t } =
    ctx;
  const token = (fetched as ApiTokenListRes | undefined)?.apiTokens?.find(
    (row) => row.id === s.tokenId,
  );
  const owner = s.userId === memberUserId ? null : memberById(s.userId);
  return {
    name: token?.name ?? s.tokenId,
    lines: [
      owner && (
        <div key="owner" style={{ fontSize: small }}>
          {rich("asks.action.tokenOwner", {
            member: <Data>{owner.name}</Data>,
          })}
        </div>
      ),
      token && (
        <div key="used" style={muted}>
          {t("settings.apiTokens.lastRequest", {
            when: token.lastUsedAt
              ? t("settings.apiTokens.about", {
                  date: formatDateTime(
                    language,
                    token.lastUsedAt,
                    "dateTimeSeconds",
                  ),
                })
              : t("settings.apiTokens.never"),
          })}
        </div>
      ),
      <div key="hint" style={muted}>
        {t("asks.action.tokenRevokeHint")}
      </div>,
    ],
    marks: {},
    gone: null,
  };
}

export function secretDeleteView(
  ctx: ActionContext,
  s: Step<"secret-delete">,
): ActionView {
  const {
    allRooms,
    fetched,
    isMobile,
    language,
    memberById,
    memberUserId,
    muted,
    read,
    readEnded,
    rich,
    rooms,
    small,
    t,
  } = ctx;
  // Another member's secret names them.
  const owner =
    s.ownerUserId && s.ownerUserId !== memberUserId
      ? (memberById(s.ownerUserId)?.name ?? s.ownerUserId)
      : null;
  const loading = read !== null && readEnded !== read;
  const secret = (fetched as SecretListRes | undefined)?.secrets?.find(
    (row) => row.name === s.name && row.createdAt === s.secretCreatedAt,
  );
  // The list said all of it: else the line never says that nothing uses it.
  const known = !!secret?.usedBy;
  const used = [
    ...(secret?.apps ?? []).map((name) => ({
      key: "asks.action.secretUser.app" as const,
      name,
    })),
    ...(secret?.usedBy?.mcpServers ?? []).map((name) => ({
      key: "asks.action.secretUser.mcpServer" as const,
      name,
    })),
    ...(secret?.usedBy?.roomIds ?? [])
      .map(
        (id) =>
          (rooms.find((r) => r.id === id) ?? allRooms.find((r) => r.id === id))
            ?.name ?? id,
      )
      .sort((a, b) => a.localeCompare(b, language))
      .map((name) => ({
        key: "asks.action.secretUser.room" as const,
        name,
      })),
  ];
  const usedList = new Intl.ListFormat(language, { type: "conjunction" })
    .formatToParts(used.map((_, index) => String(index)))
    .map((part, index) => {
      if (part.type !== "element") return part.value;
      const user = used[Number(part.value)];
      return (
        <Fragment key={index}>
          {rich(user.key, { name: <Data>{user.name}</Data> })}
        </Fragment>
      );
    });
  return {
    name: s.name,
    lines: [
      (owner || s.scope === "office") && (
        <div
          key="owner"
          data-ask-secret-owner={owner ? "member" : "office"}
          style={{ fontSize: small }}
        >
          {owner
            ? rich("asks.action.secretOwner", {
                member: <Data>{owner}</Data>,
              })
            : t("integrations.office")}
        </div>
      ),
      <div key="hint" style={muted}>
        {s.scope === "office"
          ? t("asks.action.secretHint.office")
          : owner
            ? rich("asks.action.secretHint.member", {
                member: <Data>{owner}</Data>,
              })
            : t("asks.action.secretHint.self")}
      </div>,
      <div
        key="used"
        data-ask-secret-used-by={
          loading ? "loading" : known ? "known" : "unread"
        }
        // On a phone the names often take two lines: the button keeps its
        // place when they come.
        style={{ fontSize: small, minHeight: isMobile ? "3em" : undefined }}
      >
        {loading
          ? rich("asks.action.secretUsedBy", { users: <LoadingDots /> })
          : used.length > 0
            ? rich(
                known
                  ? "asks.action.secretUsedBy"
                  : "asks.action.secretUsedByPart",
                { users: usedList },
              )
            : t(
                known
                  ? "asks.action.secretUnused"
                  : "asks.action.secretUseUnread",
              )}
      </div>,
    ],
    marks: {},
    gone: null,
    // The member who confirms has seen what uses it.
    waiting: loading,
  };
}

const PROVIDER_LABELS = { claude: "Claude", codex: "Codex" } as const;

const NEXT_CREDENTIAL = {
  personal: {
    "sign-in": "asks.action.providerNext.signIn",
    "api-key": "asks.action.providerNext.key",
    cloud: "asks.action.providerNext.cloud",
    variable: "asks.action.providerNext.variable",
  },
  office: {
    "sign-in": "asks.action.providerNext.officeSignIn",
    "api-key": "asks.action.providerNext.officeKey",
    cloud: "asks.action.providerNext.officeCloud",
    variable: "asks.action.providerNext.variable",
  },
} as const;

function effectKey(effect: ProviderRemovalEffect) {
  switch (effect.state) {
    case "moves":
      return NEXT_CREDENTIAL[effect.scope][effect.credential];
    case "unused":
      return "asks.action.providerUnused";
    case "none":
      return "asks.action.providerNone";
    case "unknown":
      return "asks.action.providerUnknown";
  }
}

export function providerRemoveView(
  ctx: ActionContext,
  s: Step<"provider-remove">,
): ActionView {
  const { fetched, isMember, isMobile, muted, read, readEnded, small, t } = ctx;
  const provider = PROVIDER_LABELS[s.provider];
  const loading = isMember && readEnded !== read;
  const accounts = (fetched as Partial<ProviderAccountsWire> | undefined)
    ?.accounts;
  const account = accounts?.find(
    (a) => a.provider === s.provider && a.scope === s.scope,
  );
  const effect =
    isMember && !loading && providerRemovalEffect(accounts ?? [], s);
  // The page's own warnings of a sign-out.
  const warning =
    s.credential !== "sign-in"
      ? null
      : account?.externalCli
        ? t("settings.signIn.externalWarning", { provider })
        : account?.explicitDirectory
          ? t("settings.signIn.directoryWarning")
          : null;
  const credential =
    s.credential === "sign-in"
      ? t("asks.action.providerSignIn")
      : s.credential === "api-key"
        ? t("settings.signIn.apiKeyLabel")
        : account?.cloud
          ? CLOUD_NAME[account.cloud.name]
          : t("asks.action.providerCloud");
  return {
    name: t("asks.action.routeName", { app: provider, name: credential }),
    lines: [
      s.scope === "office" && (
        <div key="owner" style={{ fontSize: small }}>
          {t("integrations.office")}
        </div>
      ),
      warning && (
        <div key="warning" style={{ ...muted, color: "var(--orange-text)" }}>
          {warning}
        </div>
      ),
      s.scope === "office" && (
        <div key="others" data-ask-action-others="" style={muted}>
          {t("asks.action.providerOthers")}
        </div>
      ),
      isMember && (
        <div
          key="effect"
          {...(effect ? { "data-ask-action-effect": effect.state } : {})}
          // On a phone the line often takes two: the button keeps its place
          // when it comes.
          style={{ ...muted, minHeight: isMobile ? "3em" : undefined }}
        >
          {effect ? t(effectKey(effect), { provider }) : <LoadingDots />}
        </div>
      ),
      !isMember && otherMemberLine(ctx),
    ],
    marks: { "data-ask-action-provider": s.provider },
    gone: null,
    noApply: !isMember,
    // The member who confirms has seen what their agents do next.
    waiting: loading,
  };
}

// The devices a push-device-off step can turn off, null until they are read.
export function pushChoices(
  fetched: unknown,
  s: Step<"push-device-off">,
): PushDevicesRes["devices"] | null {
  return (
    (fetched as Partial<PushDevicesRes> | undefined)?.devices?.filter((d) =>
      pushDeviceMatches(d.label, s.device),
    ) ?? null
  );
}
// The device that Apply turns off: the one picked, or the only one.
export function pushChosen(
  choices: PushDevicesRes["devices"] | null,
  pick: string | null,
): PushDevicesRes["devices"][number] | null {
  return (
    choices?.find((d) => d.id === pick) ??
    (choices?.length === 1 ? choices[0] : null)
  );
}

export function pushDeviceOffView(
  ctx: ActionContext,
  s: Step<"push-device-off">,
): ActionView {
  const {
    fetched,
    isMember,
    muted,
    pickName,
    pushPick,
    read,
    readEnded,
    rich,
    setPushPick,
    t,
  } = ctx;
  const choices = isMember ? pushChoices(fetched, s) : null;
  const chosen = pushChosen(choices, pushPick);
  const label = (d: { label: string }) => d.label || t("push.settings.unnamed");
  const name = t("push.settings.switch");
  const only = choices?.length === 1 ? label(choices[0]) : null;
  return {
    name: only ? t("asks.action.routeName", { app: name, name: only }) : name,
    lines: [
      // While it reads, the button is dimmed and no line comes: with one
      // match, the most common case, only the name changes.
      isMember && !choices && readEnded === read && (
        <div key="unread" data-ask-action-blocker="" style={ctx.blocker}>
          {t("asks.action.pushUnread")}
        </div>
      ),
      choices?.length === 0 && s.device !== undefined && (
        <div
          key="none"
          data-ask-action-push-none=""
          data-ask-action-blocker=""
          style={ctx.blocker}
        >
          {rich("asks.action.pushNoMatch", { name: <Data>{s.device}</Data> })}
        </div>
      ),
      choices && choices.length > 1 && (
        <fieldset
          key="pick"
          data-ask-action-push-pick=""
          style={{ border: "none", margin: "4px 0 0", padding: 0 }}
        >
          <legend style={muted}>{t("asks.action.pushPrompt")}</legend>
          {choices.map((d) => (
            <label
              key={d.id}
              style={{ display: "flex", gap: 6, alignItems: "baseline" }}
            >
              <input
                type="radio"
                name={pickName}
                value={d.id}
                checked={chosen?.id === d.id}
                onChange={() => setPushPick(d.id)}
              />
              <span {...noTranslate()}>{label(d)}</span>
            </label>
          ))}
        </fieldset>
      ),
      !isMember && otherMemberLine(ctx),
    ],
    marks: {},
    gone: null,
    noApply: !isMember,
    waiting: chosen === null,
  };
}

// The line for a viewer who is not the member the ask is for: only the member
// can apply it.
export function otherMemberLine({
  memberById,
  memberUserId,
  muted,
  rich,
}: Pick<ActionContext, "memberById" | "memberUserId" | "muted" | "rich">) {
  const member = memberUserId ? memberById(memberUserId) : undefined;
  return (
    <div key="other" style={muted}>
      {rich("asks.action.routeOtherMember", {
        member: member ? <Data>{member.name}</Data> : "",
      })}
    </div>
  );
}
