// The ask action cards on the office: its settings, backups, address, update,
// storage, instructions, an app opened to everyone, and a browser's access.
import { noTranslate } from "../no-translate.ts";
import type {
  AccessSettings,
  BackupStatusWire,
  LogRetentionWire,
} from "../../shared/contract-shapes.ts";
import { categoryLabel, sizeText } from "../components/StoragePane.tsx";
import { nameValues } from "../components/Data.tsx";
import { AppPublicWarning } from "../components/AppPublicWarning.tsx";
import {
  OwnChangesNote,
  OwnFilesList,
  openFilesStop,
  ownBase,
  ownCount,
} from "../components/OwnChanges.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import type { AppWire, OwnFiles } from "../../shared/types.ts";
import { formatNumber } from "../../shared/i18n/number.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { securityUpdateDue } from "../../shared/update-notice.ts";
import type {
  ActionContext,
  ActionView,
  Row,
  Step,
  Value,
} from "./ask-action-view.ts";
import type { BrowserAccess } from "../../shared/browser-extension-protocol.ts";

// The labels of the settings an office-settings step sets, with the page's
// hint for each switch that changes what agents or members get.
const OFFICE_LABEL: Record<string, PlainMessageKey> = {
  name: "common.name",
  memberUsageCap: "settings.office.memberUsageCap",
  memberUsageShare: "settings.office.memberUsageShare",
  recordTerminals: "audit.recordTerminals",
  providerFallback: "settings.office.providerFallback",
  processIsolation: "settings.office.processIsolation",
  claudeIsomuxLabel: "settings.office.claudeIsomuxLabel",
  limitResume: "settings.office.limitResume",
};
const OFFICE_HINT: Record<string, PlainMessageKey> = {
  memberUsageCap: "settings.office.memberUsageCapHint",
  recordTerminals: "audit.recordTerminalsHint",
  providerFallback: "settings.office.providerFallbackHint",
  processIsolation: "settings.office.processIsolationHint",
  claudeIsomuxLabel: "settings.office.claudeIsomuxLabelHint",
  limitResume: "settings.office.limitResumeHint",
};
const BACKUP_LABEL: Record<string, PlainMessageKey> = {
  intervalHours: "settings.storage.backupInterval",
  retention: "settings.storage.backupCopies",
  dir: "settings.storage.backupFolder",
};

export function officeSettingsView(
  ctx: ActionContext,
  s: Step<"office-settings">,
): ActionView {
  const { fetched, setting, t } = ctx;
  const now = (fetched ?? null) as Record<string, unknown> | null;
  const share = (value: unknown) =>
    t("settings.office.memberUsageShareOption", { share: String(value) });
  return {
    name: t("settings.office.title"),
    rows: Object.entries(s.set).map(([key, value]) => {
      const valueOf = (v: unknown): Value =>
        key === "memberUsageShare"
          ? { value: String(v), label: share(v) }
          : setting(v);
      const hint = OFFICE_HINT[key];
      return {
        key,
        label: t(OFFICE_LABEL[key] ?? "settings.office.title"),
        ...(now && key in now ? { current: valueOf(now[key]) } : {}),
        requested: valueOf(value),
        ...(hint ? { hint: t(hint) } : {}),
      };
    }),
    loading: now === null,
    lines: [],
    marks: {},
    gone: null,
  };
}

// A browser-access step (task 09e2ea81): the browser by name, each key it
// sets as now -> asked with the picked members by name, and a line for
// what the change newly lets agents do.
export function browserAccessView(
  ctx: ActionContext,
  s: Step<"browser-access">,
): ActionView {
  const {
    browser,
    browserMember,
    fetched,
    language,
    memberById,
    memberUserId,
    muted,
    rich,
    setting,
    stale,
    t,
  } = ctx;
  if (!browserMember) {
    const member = memberUserId ? memberById(memberUserId)?.name : undefined;
    return {
      name: t("browser.title"),
      lines: [
        <div key="other" style={muted}>
          {member
            ? rich("asks.action.routeOtherMember", { member })
            : t("asks.step.othersUnknown")}
        </div>,
      ],
      marks: {},
      gone: null,
      noApply: true,
    };
  }
  const now = browser?.access;
  const to = now && { ...now, ...s.set };
  const nameOf = (id: string) => memberById(id)?.name ?? id;
  const names = (ids: string[]) =>
    new Intl.ListFormat(language, { type: "conjunction" }).format(
      ids.map(nameOf),
    );
  const agentsLabel = (agents: BrowserAccess["agents"], members: string[]) =>
    agents === "office"
      ? t("browser.allAgents")
      : agents === "mine"
        ? t("browser.myAgents")
        : members.length
          ? t("browser.myAgentsAnd", { members: names(members) })
          : t("browser.pickedAgents");
  const picks = (members: string[]): Value => ({
    value: [...members].sort().join(","),
    label: members.length ? names(members) : t("asks.action.accessNoAddress"),
  });
  const rows: Row[] = [];
  if (s.set.agents)
    rows.push({
      key: "agents",
      label: t("browser.agents"),
      ...(now
        ? {
            current: {
              value: now.agents,
              label: agentsLabel(now.agents, now.members),
            },
          }
        : {}),
      requested: {
        value: s.set.agents,
        label: agentsLabel(s.set.agents, to?.members ?? s.set.members ?? []),
      },
    });
  // The agents row names the picks when it sets them.
  if (s.set.members && s.set.agents !== "members")
    rows.push({
      key: "members",
      label: t("asks.action.browserMembers"),
      ...(now ? { current: picks(now.members) } : {}),
      requested: picks(s.set.members),
    });
  if (s.set.openTabs !== undefined)
    rows.push({
      key: "openTabs",
      label: t("browser.openTabs"),
      ...(now ? { current: setting(now.openTabs) } : {}),
      requested: setting(s.set.openTabs),
    });
  // The lines come from the step, so they stand while the setting is read.
  const othersLine = (shown: boolean) => (
    <div
      key="others"
      style={{ ...muted, ...(shown ? {} : { visibility: "hidden" }) }}
    >
      {t("asks.action.browserOthers")}
    </div>
  );
  const gone = !!fetched && !browser;
  const notRunnable = gone
    ? t("asks.action.browserGone")
    : browser && !browser.online
      ? t("asks.action.browserOffline")
      : null;
  return {
    name: browser?.name ?? t("browser.title"),
    rows,
    loading: !now && notRunnable === null,
    waiting: !now || stale,
    blocked: notRunnable,
    lines: [
      (s.set.agents === "office" || s.set.agents === "members") &&
        othersLine(true),
      s.set.openTabs && (
        <div key="tabs" style={muted}>
          {t("asks.action.browserTabs")}
        </div>
      ),
    ],
    // Who gets the change of the other keys.
    beforeApply: !s.set.agents && (
      <>
        <div style={muted}>
          {rich("asks.action.browserAgentsNow", {
            agents: !to ? (
              notRunnable ? (
                "—"
              ) : (
                <LoadingDots />
              )
            ) : to.agents === "members" && to.members.length ? (
              rich("browser.myAgentsAnd", {
                members: nameValues(to.members.map(nameOf), language),
              })
            ) : (
              agentsLabel(to.agents, to.members)
            ),
          })}
        </div>
        {/* Picks alone let their agents in only under the members value:
            the line keeps its space until that is known. */}
        {!!s.set.members?.length && othersLine(to?.agents === "members")}
      </>
    ),
    marks: {
      ...(s.set.agents === "office"
        ? { "data-ask-action-browser-office": "" }
        : {}),
      ...(s.set.openTabs ? { "data-ask-action-browser-tabs": "" } : {}),
    },
    gone: gone ? t("asks.action.browserGone") : null,
  };
}

export function backupSettingsView(
  ctx: ActionContext,
  s: Step<"backup-settings">,
): ActionView {
  const { fetched, muted, setting, t } = ctx;
  const status = (fetched ?? null) as BackupStatusWire | null;
  const now: Record<string, unknown> | null = status
    ? {
        intervalHours: status.intervalHours,
        retention: status.retention,
        dir: status.destDir,
      }
    : null;
  const valueOf = (key: string, v: unknown): Value =>
    key === "dir" && v === null
      ? { value: "null", label: t("asks.action.backupDefaultFolder") }
      : key === "intervalHours"
        ? {
            value: String(v),
            label: `${String(v)} ${t("settings.storage.backupHours")}`,
          }
        : setting(v);
  const movesFolder = "dir" in s.set;
  return {
    name: t("settings.storage.category.backups"),
    rows: Object.entries(s.set).map(([key, value]) => ({
      key,
      label: t(BACKUP_LABEL[key] ?? "settings.storage.category.backups"),
      ...(now ? { current: valueOf(key, now[key]) } : {}),
      requested: valueOf(key, value),
    })),
    loading: now === null,
    lines: [
      movesFolder && (
        <div key="holds" style={muted}>
          {t("asks.action.backupHolds")}
        </div>
      ),
    ],
    marks: movesFolder ? { "data-ask-action-backup-holds": "" } : {},
    gone: null,
  };
}

export function officeAccessView(
  ctx: ActionContext,
  s: Step<"office-access">,
): ActionView {
  const { fetched, muted, onOff, t } = ctx;
  const now = fetched as AccessSettings | undefined;
  const address = (origin: string | null) =>
    origin || t("asks.action.accessNoAddress");
  return {
    name: t("settings.externalAccess.title"),
    ...(now ? { current: onOff(now.externalAccess) } : {}),
    loading: !now,
    requested: onOff(s.externalAccess),
    rows: [
      {
        key: "publicOrigin",
        label: t("settings.externalAccess.publicUrl"),
        ...(now
          ? {
              current: {
                value: now.publicOrigin ?? "",
                label: address(now.publicOrigin),
              },
            }
          : {}),
        requested: {
          value: s.publicOrigin,
          label: address(s.publicOrigin),
        },
      },
    ],
    lines: [
      <div key="restart" style={muted}>
        {t("asks.action.accessRestart")}
      </div>,
    ],
    marks: {},
    gone: null,
  };
}

export function officeUpdateView(
  ctx: ActionContext,
  s: Step<"office-update">,
): ActionView {
  const { fetched, muted, phase, small, t, tn, updateInfo } = ctx;
  const info = fetched as
    { busyAgents?: number; ownFiles?: OwnFiles | null } | undefined;
  const running = updateInfo
    ? (updateInfo.current.release ??
      ("version" in updateInfo.current
        ? updateInfo.current.version
        : updateInfo.current.sha.slice(0, 7)))
    : null;
  const busy = info?.busyAgents;
  const readOver = ctx.readEnded === ctx.read;
  const latest = updateInfo?.latest?.tag === s.tag ? updateInfo.latest : null;
  const notes = latest?.url;
  const started = phase === "ran";
  const own = updateInfo?.ownChanges;
  const stopped = openFilesStop(updateInfo);
  const runningLabel =
    updateInfo && own
      ? tn("settings.update.ownVersion", ownCount(own), {
          version: ownBase(updateInfo, own),
        })
      : running;
  return {
    name: "Isomux",
    ...(running && runningLabel
      ? { current: { value: running, label: runningLabel } }
      : {}),
    loading: !updateInfo,
    requested: { value: s.tag, label: s.tag },
    lines: [
      latest && securityUpdateDue(updateInfo) && (
        <div
          key="security"
          data-security-update=""
          style={{
            fontSize: small,
            fontWeight: 600,
            color: "var(--orange-text)",
          }}
        >
          {t("settings.update.securityLine")}
        </div>
      ),
      own && !started && (own.files === 0 || stopped) && (
        <OwnChangesNote
          key="own"
          own={own}
          style={{ fontSize: small }}
          code={(chunk) => <code>{chunk}</code>}
        />
      ),
      own && !started && ctx.sessionContext?.role === "owner" && (
        <div key="own-files" style={{ fontSize: small }}>
          <OwnFilesList
            own={own}
            files={info ? (info.ownFiles ?? null) : readOver ? null : undefined}
            read={ctx.readAgain}
          />
        </div>
      ),
      <div key="restart" style={{ fontSize: small }}>
        {t("settings.update.restartWarning")}
      </div>,
      // There from the start, so the lines below do not move at the answer.
      <div key="busy" style={muted}>
        {typeof busy !== "number" ? (
          info || readOver ? (
            t("settings.update.busyUnavailable")
          ) : (
            <LoadingDots />
          )
        ) : busy === 0 ? (
          t("settings.update.busyNone")
        ) : (
          tn("settings.update.busy", busy)
        )}
      </div>,
      notes && (
        <div key="notes" style={muted}>
          <a href={notes} target="_blank" rel="noreferrer">
            {t("settings.update.releaseNotes")}
          </a>
        </div>
      ),
      started && (
        <div key="started" style={{ fontSize: small }}>
          {t("update.screen.title")}
        </div>
      ),
    ],
    // The line on the own changes says why.
    waiting: stopped,
    marks: started ? { "data-ask-action-started": "" } : {},
    gone: null,
  };
}

export function storagePruneView(
  ctx: ActionContext,
  s: Step<"storage-prune">,
): ActionView {
  const { language, muted, olderThan, preview, small, t } = ctx;
  return {
    name: categoryLabel(t, s.target),
    requested: olderThan(s.olderThanDays),
    rows:
      s.keepPerAgent === undefined
        ? []
        : [
            {
              key: "keepPerAgent",
              label: t("settings.storage.keepPerAgent"),
              requested: {
                value: String(s.keepPerAgent),
                label: String(s.keepPerAgent),
              },
            },
          ],
    lines: [
      preview && (
        <div key="preview" style={{ fontSize: small }}>
          {preview.candidates.length > 0
            ? t("settings.storage.planCount", {
                count: formatNumber(language, preview.candidates.length),
                target: categoryLabel(t, s.target).toLowerCase(),
                size: sizeText(language, t, preview.bytes),
              })
            : t("settings.storage.planEmpty", {
                target: categoryLabel(t, s.target).toLowerCase(),
              })}
        </div>
      ),
      <div key="undo" style={muted}>
        {t("settings.storage.cannotUndo")}
      </div>,
    ],
    marks: preview
      ? { "data-ask-action-preview-count": String(preview.candidates.length) }
      : {},
    gone: null,
  };
}

// The rule ask of "... and automate" (task 33891b5b): whose instructions
// get the line, and the line as Apply writes it.
export function instructionsLineView(
  ctx: ActionContext,
  s: Step<"instructions-line">,
): ActionView {
  const { agents, allRooms, isMobile, rooms, t, users } = ctx;
  const name =
    s.scope === "agent"
      ? t("asks.action.instructionsAgent", {
          agent: agents.find((a) => a.id === s.targetId)?.name ?? s.targetId,
        })
      : s.scope === "room"
        ? t("asks.action.instructionsRoom", {
            room:
              (
                rooms.find((r) => r.id === s.targetId) ??
                allRooms.find((r) => r.id === s.targetId)
              )?.name ?? s.targetId,
          })
        : t("asks.action.instructionsMember", {
            member:
              [...users.values()].find((u) => u.id === s.targetId)?.name ??
              s.targetId,
          });
  return {
    name,
    lines: [
      <div
        key="line"
        data-ask-action-line=""
        {...noTranslate()}
        style={{
          paddingLeft: 8,
          borderLeft: "2px solid var(--border-light)",
          color: "var(--text-primary)",
          fontSize: isMobile ? 13 : 12,
          overflowWrap: "anywhere",
          whiteSpace: "pre-wrap",
        }}
      >
        {s.line}
      </div>,
    ],
    marks: {},
    gone: null,
  };
}

export function appPublicView(
  ctx: ActionContext,
  s: Step<"app-public">,
): ActionView {
  const { appOsUser, fetched, muted, phase, t } = ctx;
  // The ask brings the value, so the whole warning draws at once. The read
  // can be newer: the ask is not sent again when the OS user changes. Only an
  // office owner's list has osUser.
  const app = Array.isArray(fetched)
    ? (fetched as AppWire[]).find(
        (one) => one.name === s.name && one.createdAt === s.appCreatedAt,
      )
    : undefined;
  const reach = app ? app.osUser : appOsUser;
  return {
    name: s.name,
    lines: [
      <AppPublicWarning key="warning" reach={reach} />,
      phase === "running" && (
        <div key="moving" role="status" style={muted}>
          {t("apps.public.moving")}
        </div>
      ),
    ],
    marks: {},
    gone: null,
  };
}

export function storageCompressView(
  ctx: ActionContext,
  s: Step<"storage-compress">,
): ActionView {
  const { muted, olderThan, t } = ctx;
  return {
    name: t("settings.storage.compressSection"),
    requested: olderThan(s.olderThanDays),
    lines: [
      <div key="hint" style={muted}>
        {t("settings.storage.compressHint")}
      </div>,
    ],
    marks: {},
    gone: null,
  };
}

// A row per key of `set`: the age now and the one asked (null: off), as
// the Storage page names them.
export function storageRetentionView(
  ctx: ActionContext,
  s: Step<"storage-retention">,
): ActionView {
  const { fetched, t, tn } = ctx;
  const now = (fetched ?? null) as LogRetentionWire | null;
  const valueOf = (v: unknown): Value => ({
    value: String(v),
    label:
      typeof v === "number"
        ? tn("common.days", v)
        : t("settings.storage.autoDeleteOff"),
  });
  return {
    name: t("settings.storage.autoSection"),
    rows: Object.entries(s.set).map(([key, value]) => ({
      key,
      label: t(
        key === "deleteAfterDays"
          ? "settings.storage.autoDeleteAfter"
          : "settings.storage.autoCompressAfter",
      ),
      ...(now
        ? {
            current: valueOf(
              key === "deleteAfterDays"
                ? now.deleteAfterDays
                : now.compressAfterDays,
            ),
          }
        : {}),
      requested: valueOf(value),
      ...(key === "deleteAfterDays" && typeof value === "number" && now
        ? {
            hint: t("settings.storage.autoDeleteHint", {
              count: String(now.keepPerAgent),
            }),
          }
        : {}),
    })),
    loading: now === null,
    lines: [],
    marks: {},
    gone: null,
  };
}
