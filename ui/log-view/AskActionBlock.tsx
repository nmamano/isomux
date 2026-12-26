// The action of an action ask (task e3d1bc63): its target, the value now,
// read live from the office state, and the value asked for, with what that
// value gives. Apply runs it as the member (POST /api/asks/:askId/action). A
// refusal shows here and the ask stays open; the server closes the ask when
// the state reaches the value, by Apply or by hand, so after a run Apply
// stays off until the card goes.
//
// Kinds: an agent's access stop (agent-access), one room of a member's room
// access (member-room), a member's role (member-role) and permission pack
// (member-pack), the member's own preferences (member-preferences) and room
// lists (member-view), and the office and backup settings (office-settings,
// backup-settings). A kind that sets several keys draws one row per key.
// Part 4: a member's sign-in link (sign-in-link), their sign-out on every
// device (member-sessions), their unused links taken back
// (sign-in-links-revoke), one session ended (session-revoke, task 43b67f3a),
// a personal API token (api-token), a token revoked
// (api-token-revoke), a secret deleted (secret-delete, task 07fddc2a) and the
// office's outside access (office-access). A link
// or token the Apply makes goes to the store's askResults, which outlive this
// card: the ask closes as it is made, often before the Apply answers.
// Part 5: a member's removal (member-remove), restore (member-restore) and
// delete for good (member-purge), the office update (office-update), and the
// storage prune and compress (storage-prune, storage-compress), whose results
// go to askResults too.
// The outside-channel route cards (whatsapp-route, discord-route,
// telegram-route, messaging-route) are in ask-action-routes.tsx.
// Task 2ff2729f: the ages of the daily automatic cleanup
// (storage-retention).
// Task 8852553c: a member's sign-in link given another 3 days
// (sign-in-link-extend) and a member's avatar (member-avatar).

import { Fragment, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useAppState, useDispatch, type AskResult } from "../store.tsx";
import { updateScreen } from "../update-watch.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { TokenSendReachLine } from "../components/TokenSendReachLine.tsx";
import { noTranslate } from "../no-translate.ts";
import { agentAccessOf } from "../../shared/agent-access.ts";
import type { ActionStepRequest } from "../../shared/types.ts";
import type { MemberViewList } from "../../shared/action-steps.ts";
import {
  roomViewLevel,
  type RoomViewLevel,
} from "../../shared/room-view-level.ts";
import type {
  AccessSettings,
  AccessibleRoomWire,
  ApiTokenListRes,
  BackupStatusWire,
  LogRetentionWire,
  CompressResultWire,
  MemberOsUserWire,
  PrunePlanWire,
  PruneResultWire,
  RemovedMemberListRes,
  SecretListRes,
} from "../../shared/contract-shapes.ts";
import { categoryLabel, sizeText } from "../components/StoragePane.tsx";
import { formatSince } from "../components/access-shared.tsx";
import {
  FailureRow,
  OsUserPublicApps,
  OS_USER_POLL_CAP_MS,
  OS_USER_POLL_MS,
  WarningRow,
  runErrorLine,
} from "../components/MemberOsUserSection.tsx";
import { nameValues } from "../components/Data.tsx";
import { AppPublicWarning } from "../components/AppPublicWarning.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { MaskedInput } from "../components/MaskedInput.tsx";
import { dialogInput } from "../components/dialog-styles.ts";
import type {
  AppOsUserReach,
  AppWire,
  InviteWire,
  SessionWire,
} from "../../shared/types.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { GhostGraphic } from "../office/ghostVariants.tsx";
import { formatNumber } from "../../shared/i18n/number.ts";
import { accessSummary, roomsSummary } from "../components/ApiTokensPane.tsx";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import { isThemeId } from "../../shared/theme-ids.ts";
import { getThemeById } from "../themes.ts";
import { isVoiceOutput, resolveVoice } from "../../shared/voice.ts";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { AREA_LABEL as PACK_AREA_LABEL } from "../components/AreaLevelsGrid.tsx";
import {
  LEVEL_LABEL,
  STOP_HINT,
  STOP_LABEL,
} from "../components/AccessSlider.tsx";
import {
  LEVEL_MEANING,
  LEVEL_NAME,
} from "../components/RoomViewLevelControl.tsx";
import {
  actionTextStyles,
  memberById as memberOf,
  type ActionView,
  type Row,
  type Step,
  type Value,
} from "./ask-action-view.ts";
import { useRouteAsk } from "./ask-action-routes.tsx";
import type {
  BrowserAccess,
  MemberBrowserStatus,
} from "../../shared/browser-extension-protocol.ts";

// The button's label: the action the tap runs. A kind that sets values says
// Apply; a kind that makes or ends something names it (task 29a3cb9c).
export function actionButtonKey(step: ActionStepRequest): PlainMessageKey {
  switch (step.kind) {
    case "agent-access":
    case "member-pack":
    case "member-preferences":
    case "member-view":
    case "office-settings":
    case "backup-settings":
    case "office-access":
    case "storage-retention":
    case "messaging-route":
    case "whatsapp-route":
    case "discord-route":
    case "telegram-route":
    case "browser-access":
      return "asks.action.apply";
    case "sign-in-link":
      return "asks.action.button.signInLink";
    case "api-token":
      return "asks.action.button.apiToken";
    case "member-sessions":
      return "asks.action.button.memberSessions";
    case "session-revoke":
      return "asks.action.button.sessionRevoke";
    case "sign-in-links-revoke":
      return "asks.action.button.signInLinksRevoke";
    case "api-token-revoke":
      return "asks.action.button.apiTokenRevoke";
    case "secret-delete":
      return "asks.action.button.secretDelete";
    case "member-room":
      return step.grant
        ? "asks.action.button.roomGrant"
        : "asks.action.button.roomRemove";
    case "member-role":
      return step.role === "owner"
        ? "asks.action.button.makeOwner"
        : "asks.action.button.makeMember";
    case "member-remove":
      return "asks.action.button.memberRemove";
    case "member-restore":
      return "asks.action.button.memberRestore";
    case "member-purge":
      return "asks.action.button.memberPurge";
    case "instructions-line":
      return "asks.action.button.instructionsLine";
    case "app-public":
      return "apps.public.confirm";
    // The settings pages' own labels for the same action.
    case "office-update":
      return "settings.update.updateNow";
    case "storage-prune":
      return "settings.storage.deletePermanently";
    case "storage-compress":
      return "settings.storage.compress";
    case "member-os-user":
      return step.on
        ? "asks.action.button.osUserOn"
        : "asks.action.button.osUserOff";
    // The Invites page's own label.
    case "sign-in-link-extend":
      return "settings.invites.extend";
    case "member-avatar":
      return "asks.action.apply";
    case "member-email":
      return step.email === null
        ? "asks.action.button.memberEmailRemove"
        : "asks.action.button.memberEmail";
    default: {
      const unknown: never = step;
      return unknown;
    }
  }
}

// A row whose value now equals the value asked for shows it once, with no
// arrow.
const sameValue = (now: Value, asked: Value) =>
  now.value === asked.value && now.label === asked.label;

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
const PREFERENCE_LABEL: Record<string, PlainMessageKey> = {
  language: "settings.sidebar.language",
  theme: "common.theme",
  voiceInput: "integrations.voice.mic",
  voiceOutput: "integrations.voice.readAloud",
  voiceName: "integrations.voice.voiceName",
};
const BACKUP_LABEL: Record<string, PlainMessageKey> = {
  intervalHours: "settings.storage.backupInterval",
  retention: "settings.storage.backupCopies",
  dir: "settings.storage.backupFolder",
};
// The room's view level after a member-view step, from the level now
// (undefined when the member's lists are not known) and whether the room
// keeps its tucked flag. It mirrors clampViewFields and viewRefusal on the
// server: a step the server refuses (sound or push for a hidden or tucked
// room) shows the level it asks for.
function levelAfterView(
  list: MemberViewList,
  on: boolean,
  now: RoomViewLevel | undefined,
  keepsTucked: boolean,
): RoomViewLevel {
  switch (list) {
    case "shown":
      if (!on) return "hidden";
      if (now === undefined || now === "hidden")
        return keepsTucked ? "tucked" : "shown";
      return now;
    case "tucked":
      if (on) return now === "hidden" ? "hidden" : "tucked";
      return now === undefined || now === "tucked" ? "shown" : now;
    case "notif":
      if (on) return now === "push" ? "push" : "notify";
      return now === undefined || now === "notify" || now === "push"
        ? "shown"
        : now;
    case "push":
      if (on) return "push";
      return now === undefined || now === "push" ? "notify" : now;
  }
}

// How often a browser-access card reads a browser that has not told its
// setting: offline, or just connected.
const BROWSER_POLL_MS = 5000;

export function AskActionBlock({
  askId,
  askingAgentId,
  memberUserId,
  step,
  appOsUser,
  isMobile,
  onRunning,
}: {
  askId: string;
  askingAgentId: string;
  // The member the ask is for.
  memberUserId?: string;
  step: ActionStepRequest;
  // AskMemberWire.appOsUser.
  appOsUser?: AppOsUserReach;
  isMobile: boolean;
  // Whether the action runs: the card is frozen meanwhile (task 895baf2a).
  onRunning?: (running: boolean) => void;
}) {
  const i18n = useI18n();
  const { t, tn, rich, language } = i18n;
  const {
    agents,
    users,
    rooms,
    allRooms,
    office,
    activeSessions,
    activeSessionsLoaded,
    sessionContext,
    invitesList,
    invitesLoaded,
    updateInfo,
    updateWatch,
    connected,
  } = useAppState();
  const dispatch = useDispatch();
  // A member's tokens: the member's own list, or an owner's view of another
  // member's (null until the member list names them).
  function tokensPath(userId: string): string | null {
    if (userId === memberUserId) return "/api/me/api-tokens";
    const owner = [...users.values()].find((u) => u.id === userId);
    return owner
      ? `/api/users/${encodeURIComponent(owner.name)}/api-tokens`
      : null;
  }
  // The list of the secrets that a secret-delete step's secret is in.
  function secretsPath(s: Step<"secret-delete">): string | null {
    if (s.scope === "office") return "/api/office/secrets";
    const owner = s.ownerUserId ? memberOf(users, s.ownerUserId) : undefined;
    return owner
      ? `/api/users/${encodeURIComponent(owner.name)}/secrets`
      : null;
  }
  // A browser-access step reads the viewer's browsers, so only the member
  // the ask is for reads them.
  const browserMember =
    step.kind === "browser-access" &&
    memberUserId !== undefined &&
    sessionContext?.userId === memberUserId;
  // The settings the state does not carry, read when the card shows: the
  // office settings (again on each office settings change), the backup
  // settings, the member's rooms, hidden ones included, the access settings,
  // the tokens of a token's owner, and the secrets of a secret's scope.
  const read =
    step.kind === "office-settings"
      ? "/api/office/settings"
      : step.kind === "backup-settings"
        ? "/api/backup/status"
        : step.kind === "member-view"
          ? "/api/me/rooms"
          : step.kind === "office-access"
            ? "/api/office/access"
            : step.kind === "api-token-revoke"
              ? tokensPath(step.userId)
              : step.kind === "member-restore" || step.kind === "member-purge"
                ? "/api/removed-members"
                : step.kind === "office-update"
                  ? "/api/office/update"
                  : step.kind === "storage-retention"
                    ? "/api/storage/retention"
                    : step.kind === "app-public"
                      ? "/api/apps"
                      : step.kind === "secret-delete"
                        ? secretsPath(step)
                        : browserMember
                          ? "/api/me/browser"
                          : null;
  const [fetched, setFetched] = useState<unknown>(undefined);
  // The path whose read last ended, answered or failed.
  const [readEnded, setReadEnded] = useState<string | null>(null);
  // Counts up to read again: after a refused Apply of a browser-access step,
  // and while its browser has not told its setting.
  const [reads, setReads] = useState(0);
  // A refused Apply of a browser-access step: the value shown may be old, so
  // Apply waits for the next read.
  const [stale, setStale] = useState(false);
  const route = useRouteAsk({ step, askId, memberUserId, isMobile });
  useEffect(() => {
    if (!read) return;
    let live = true;
    apiFetch("GET", read)
      .then((res) => {
        if (live) setFetched(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!live) return;
        setStale(false);
        setReadEnded(read);
      });
    return () => {
      live = false;
    };
    // appOsUser: a new value on the ask can be newer than the last read.
  }, [read, office, reads, appOsUser]);
  const browser = browserMember
    ? (fetched as MemberBrowserStatus | undefined)?.browsers.find(
        (b) => b.id === step.browserId,
      )
    : undefined;
  const awaitsBrowser =
    browserMember && !browser?.access && (!fetched || !!browser);
  useEffect(() => {
    if (!awaitsBrowser) return;
    const timer = setInterval(() => setReads((n) => n + 1), BROWSER_POLL_MS);
    return () => clearInterval(timer);
  }, [awaitsBrowser]);
  // A sign-out or a links revoke counts the member's sessions or links from
  // the lists the office keeps live; seeded here when no page has yet. Keyed
  // on sessionContext too: see useAccessListsSeed.
  const needs =
    step.kind === "member-sessions" || step.kind === "session-revoke"
      ? "sessions"
      : step.kind === "sign-in-links-revoke" ||
          step.kind === "sign-in-link-extend"
        ? "invites"
        : null;
  useEffect(() => {
    if (needs === "sessions" && !activeSessionsLoaded)
      apiFetch<{ sessions: SessionWire[] }>("GET", "/api/sessions")
        .then((r) =>
          dispatch({ type: "sessions_active_list", sessions: r.sessions }),
        )
        .catch(() => {});
    if (needs === "invites" && !invitesLoaded)
      apiFetch<{ invites: InviteWire[] }>("GET", "/api/invites")
        .then((r) => dispatch({ type: "invites_list", invites: r.invites }))
        .catch(() => {});
  }, [needs, activeSessionsLoaded, invitesLoaded, sessionContext, dispatch]);
  // "confirming" after a first click that asks again, "previewing" while a
  // prune's dry run is out, "running" while the run's POST is out, "ran"
  // after the run's 2xx. A preview does not freeze the card: the confirm
  // must take the focus as it comes, and an inert card cannot.
  const [phase, setPhase] = useState<
    "idle" | "confirming" | "previewing" | "running" | "ran"
  >("idle");
  // A prune's dry run, from its first click.
  const [preview, setPreview] = useState<PrunePlanWire | null>(null);
  // Nil's UI rule (AGENTS.md, 2026-11-05): a destructive Apply asks again
  // before it runs, as the card has no Undo: a removal, a delete for good, a
  // prune, a sign-out, a revoke, a secret, a room access taken away, an owner made a
  // member, an app opened to everyone, and an update (its restart cuts every turn, with no way back). A
  // prune's first click is its preview. The others run on the first click:
  // the card already shows what they change.
  const confirms =
    step.kind === "member-remove" ||
    step.kind === "member-purge" ||
    step.kind === "storage-prune" ||
    step.kind === "member-sessions" ||
    step.kind === "session-revoke" ||
    step.kind === "sign-in-links-revoke" ||
    step.kind === "api-token-revoke" ||
    step.kind === "secret-delete" ||
    step.kind === "office-update" ||
    step.kind === "app-public" ||
    (step.kind === "member-room" && !step.grant) ||
    (step.kind === "member-role" && step.role === "member");
  const [error, setError] = useState<string | null>(null);
  // One run at a time: a second click in the same frame still sees "idle".
  const running = useRef(false);
  // The confirm takes the focus, so the blur that ends it comes in every
  // browser: Chrome drops the focus of the button disabled for a prune's
  // preview with no blur, and Safari does not focus a clicked button.
  const applyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (phase === "confirming")
      applyButton.current?.focus({ preventScroll: true });
  }, [phase]);

  // A member-os-user step (task 4088f164) reads the member's OS user as the
  // Members page does, and again every OS_USER_POLL_MS after its Apply and
  // while a run or a move goes on, up to OS_USER_POLL_CAP_MS. The password
  // stays in this card's state only, cleared at the start of a run.
  const osUserPath =
    step.kind === "member-os-user"
      ? (() => {
          const name = [...users.values()].find(
            (u) => u.id === step.userId,
          )?.name;
          return name ? `/api/users/${encodeURIComponent(name)}/os-user` : null;
        })()
      : null;
  // When the card first drew: whether a sign-in link's stored expiry has
  // passed, while the live list loads.
  const [drawnAt] = useState(() => Date.now());
  const [osView, setOsView] = useState<MemberOsUserWire | null>(null);
  const [osPassword, setOsPassword] = useState("");
  // The attempt's stamp at Apply: a failure with another stamp is this run's.
  const osAttemptAtApply = useRef<number | undefined>(undefined);
  // Each Apply's 2xx starts a run; a read counts for the run only when it
  // was made after that 2xx (osReadRun === osRun), as the read from before
  // has no running attempt yet.
  const osRunRef = useRef(0);
  const [osRun, setOsRun] = useState(0);
  const [osReadRun, setOsReadRun] = useState(0);
  // The reads stopped at OS_USER_POLL_CAP_MS: the card no longer knows.
  const [osCapped, setOsCapped] = useState(false);
  // Whether the read came.
  const readOsUser = (path: string, live: () => boolean = () => true) => {
    const run = osRunRef.current;
    return apiFetch<MemberOsUserWire>("GET", path).then(
      (next) => {
        if (live()) {
          setOsView(next);
          setOsReadRun(run);
        }
        return true;
      },
      () => false,
    );
  };
  useEffect(() => {
    if (!osUserPath) return;
    let live = true;
    void readOsUser(osUserPath, () => live);
    return () => {
      live = false;
    };
  }, [osUserPath]);
  const osBusy =
    osView?.attempt?.status === "running" || osView?.state === "moving";
  const osPolling = !!osUserPath && (phase === "ran" || osBusy);
  useEffect(() => {
    if (!osPolling || !osUserPath) return;
    let live = true;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks++;
      if (ticks * OS_USER_POLL_MS > OS_USER_POLL_CAP_MS) {
        clearInterval(timer);
        setOsCapped(true);
        return;
      }
      void readOsUser(osUserPath, () => live);
    }, OS_USER_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [osPolling, osUserPath]);
  // This card's run failed, stopped or warned: the result shows, and the
  // password field and Apply come back, or Close where the change is made.
  const osAttempt = osView?.attempt;
  useEffect(() => {
    if (
      phase === "ran" &&
      step.kind === "member-os-user" &&
      (osAttempt?.status === "failed" ||
        osAttempt?.status === "stopped" ||
        osAttempt?.status === "warned") &&
      osAttempt.at !== osAttemptAtApply.current
    ) {
      running.current = false;
      setPhase("idle");
    }
  }, [phase, step.kind, osAttempt?.status, osAttempt?.at]);
  // The step's own command ended with warnings.
  const osWarned =
    step.kind === "member-os-user" &&
    osAttempt?.status === "warned" &&
    osAttempt.action === (step.on ? "enable" : "disable")
      ? osAttempt
      : null;
  // The change is made, and the command warned, or failed after an off: the
  // server keeps the ask open until the member closes it (task 34574d6e,
  // held in server/step-asks-members.ts).
  const osResult =
    step.kind === "member-os-user" &&
    osView?.state === (step.on ? "on" : "off") &&
    (step.osUser === undefined || osView.osUser?.name === step.osUser)
      ? (osWarned ??
        (!step.on &&
        osAttempt?.status === "failed" &&
        osAttempt.action === "disable"
          ? osAttempt
          : null))
      : null;
  const [closing, setClosing] = useState(false);
  // The action runs while its POST is out. After the 2xx, most kinds are
  // done (the server closes the ask), but an OS user's run goes on until a
  // read after the 2xx shows it ended (a done one stays: the close comes),
  // or the reads stop; an update goes on until it is seen to fail.
  const runGoesOn =
    phase === "running" ||
    (phase === "ran" &&
      (step.kind === "member-os-user"
        ? !osCapped &&
          (osReadRun !== osRun ||
            osBusy ||
            osView?.state === (step.on ? "on" : "off"))
        : step.kind === "office-update" &&
          updateScreen(updateWatch, updateInfo, connected).kind !== "failed"));
  useEffect(() => {
    onRunning?.(runGoesOn);
  }, [onRunning, runGoesOn]);
  useEffect(() => () => onRunning?.(false), [onRunning]);
  const { fontSize, small, muted, blocker } = actionTextStyles(isMobile);

  // The first click of a kind that asks again: a prune's preview (the page's
  // dry run, with the step's policy), else the confirm state.
  async function firstClick() {
    if (step.kind !== "storage-prune") {
      setPhase("confirming");
      return;
    }
    running.current = true;
    setPhase("previewing");
    setError(null);
    try {
      const res = await apiFetch<{ plan: PrunePlanWire }>(
        "POST",
        "/api/storage/prune",
        {
          target: step.target,
          olderThanDays: step.olderThanDays,
          ...(step.keepPerAgent === undefined
            ? {}
            : { keepPerAgent: step.keepPerAgent }),
        },
      );
      // The server refuses that apply: say why instead of offering it.
      if (res.plan.skipped.some((v) => v.reason === "queue-state-unknown")) {
        setError(t("settings.storage.queueUnreadable"));
        setPhase("idle");
      } else {
        setPreview(res.plan);
        setPhase("confirming");
      }
    } catch (err) {
      setPhase("idle");
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      running.current = false;
    }
  }

  // The member saw the result `at`: the ask closes. Another result by now is
  // read again and shown.
  async function closeSeen(at: number) {
    if (closing) return;
    setClosing(true);
    setError(null);
    try {
      await apiFetch("POST", `/api/asks/${askId}/action`, { seen: at });
    } catch (err) {
      const stale =
        err instanceof ApiError &&
        (err.code === "result_changed" || err.code === "not_runnable") &&
        !!osUserPath &&
        (await readOsUser(osUserPath));
      if (!stale) setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setClosing(false);
    }
  }

  async function apply() {
    if (running.current) return;
    if (confirms && phase !== "confirming") return firstClick();
    running.current = true;
    setPhase("running");
    setError(null);
    if (step.kind === "member-os-user") {
      osAttemptAtApply.current = osView?.attempt?.at;
      setOsCapped(false);
    }
    try {
      const body = await apiFetch<unknown>(
        "POST",
        `/api/asks/${askId}/action`,
        step.kind === "member-os-user"
          ? osView?.run === "password"
            ? { password: osPassword }
            : undefined
          : (route.body ??
              (step.kind === "browser-access" && browser?.access
                ? // The setting as the card shows it: the browser refuses the
                  // change when it has another one.
                  { from: browser.access }
                : step.kind === "instructions-line"
                  ? // The line as the card shows it: a changed rule is refused.
                    { scope: step.scope, line: step.line }
                  : undefined)),
      );
      // Through the store, as this card may be gone: the ask closed as the
      // link or token was made.
      const result = resultOf(body);
      if (result) dispatch({ type: "ask_result_shown", askId, result });
      if (step.kind === "member-os-user") {
        setOsPassword("");
        setOsRun(++osRunRef.current);
        if (osUserPath) void readOsUser(osUserPath);
      }
      setPhase("ran");
    } catch (err) {
      running.current = false;
      setPhase("idle");
      setPreview(null);
      // The setting may have changed since the card read it.
      if (step.kind === "browser-access") {
        setStale(true);
        setReads((n) => n + 1);
      }
      // Another device made the change: the card shows how it ended.
      if (
        step.kind === "member-os-user" &&
        err instanceof ApiError &&
        err.code === "step_done" &&
        osUserPath &&
        (await readOsUser(osUserPath))
      ) {
        setOsPassword("");
        return;
      }
      setError(
        step.kind === "member-os-user"
          ? runErrorLine(err, t)
          : err instanceof ApiError
            ? err.message
            : String(err),
      );
    }
  }

  const memberById = (userId: string) => memberOf(users, userId);

  // The sign-in link or token in a run's answer, or null. Read once, here:
  // the server keeps neither.
  function resultOf(body: unknown): AskResult | null {
    const b = (body ?? {}) as Record<string, unknown>;
    const memberName = (userId: string | undefined) =>
      (userId && memberById(userId)?.name) || "";
    // The member who applies is the one the ask is for: their own link is
    // for their device, another member's is to send on.
    const link = (value: unknown, userId: string | undefined) =>
      typeof value === "string" && value
        ? {
            kind: "sign-in-link" as const,
            agentId: askingAgentId,
            target: memberName(userId),
            value,
            forSelf: userId === memberUserId,
          }
        : null;
    switch (step.kind) {
      case "sign-in-link":
        return link(b.url, step.userId);
      // The link for the new address is always the member's own.
      case "office-access":
        return link(b.signInUrl, memberUserId);
      case "api-token":
        return typeof b.token === "string" && b.token
          ? {
              kind: "api-token",
              agentId: askingAgentId,
              target: step.name,
              value: b.token,
              forSelf: false,
            }
          : null;
      case "storage-prune":
        return b.applied
          ? {
              kind: "storage-prune",
              agentId: askingAgentId,
              target: step.target,
              applied: b.applied as PruneResultWire,
            }
          : null;
      case "storage-compress":
        return b.applied
          ? {
              kind: "storage-compress",
              agentId: askingAgentId,
              applied: b.applied as CompressResultWire,
            }
          : null;
      default:
        return null;
    }
  }
  // The asking agent's manager: a change that widens their reach widens the
  // agent's too.
  const managerUserId = agents.find((a) => a.id === askingAgentId)?.userId;
  const managerLine = (userId: string) =>
    userId === managerUserId ? (
      <div key="manager" style={muted}>
        {t("asks.action.manager")}
      </div>
    ) : null;

  function agentAccessView(s: Step<"agent-access">): ActionView {
    const target = agents.find((a) => a.id === s.agentId);
    const current = target ? agentAccessOf(target) : null;
    // A pack an older version stored on the step is not shown: Apply sends
    // the stop alone.
    const self = s.agentId === askingAgentId;
    return {
      name: target?.name ?? s.agentId,
      ...(current
        ? { current: { value: current, label: t(STOP_LABEL[current]) } }
        : {}),
      requested: { value: s.access, label: t(STOP_LABEL[s.access]) },
      lines: [
        <div key="hint" style={muted}>
          {t(STOP_HINT[s.access])}
        </div>,
        self && (
          <div key="self" style={muted}>
            {t("asks.action.self")}
          </div>
        ),
      ],
      marks: self ? { "data-ask-action-self": "" } : {},
      gone: target ? null : t("asks.action.gone"),
    };
  }

  function memberRoomView(s: Step<"member-room">): ActionView {
    const member = memberById(s.userId);
    const room =
      rooms.find((r) => r.id === s.roomId) ??
      allRooms.find((r) => r.id === s.roomId);
    const label = (granted: boolean) =>
      granted ? t("asks.action.roomGranted") : t("asks.action.roomRemoved");
    // An owner reaches every room by rule. A member's rooms are in the full
    // record only (an owner's view).
    const has =
      member?.role === "owner"
        ? true
        : member?.allowedRooms
          ? member.allowedRooms.includes(s.roomId)
          : undefined;
    const widens = s.grant && s.userId === managerUserId;
    return {
      name: member?.name ?? s.userId,
      ...(has !== undefined
        ? {
            current: {
              value: has ? "granted" : "removed",
              label: label(has),
            },
          }
        : {}),
      requested: {
        value: s.grant ? "granted" : "removed",
        label: label(s.grant),
      },
      lines: [
        <div key="room" {...noTranslate()} style={{ fontSize: small }}>
          {room?.name ?? s.roomId}
        </div>,
        <div key="hint" style={muted}>
          {t(
            s.grant
              ? "asks.action.roomGrantHint"
              : "asks.action.roomRemoveHint",
          )}
        </div>,
        widens && managerLine(s.userId),
      ],
      marks: widens ? { "data-ask-action-manager": "" } : {},
      gone: member ? null : t("asks.action.memberGone"),
    };
  }

  function memberRoleView(s: Step<"member-role">): ActionView {
    const member = memberById(s.userId);
    const label = (role: "owner" | "member") =>
      role === "owner"
        ? t("asks.action.roleOwner")
        : t("asks.action.roleMember");
    const widens = s.role === "owner" && s.userId === managerUserId;
    const selfDemote = s.role === "member" && s.userId === memberUserId;
    return {
      name: member?.name ?? s.userId,
      ...(member
        ? { current: { value: member.role, label: label(member.role) } }
        : {}),
      requested: { value: s.role, label: label(s.role) },
      lines: [
        <div key="hint" style={muted}>
          {t(
            s.role === "owner"
              ? "settings.role.officeOwnerExplanation"
              : "asks.action.roleMemberHint",
          )}
        </div>,
        widens && managerLine(s.userId),
        selfDemote && (
          <div key="self-demote" style={{ fontSize: small }}>
            {t("asks.action.selfDemote")}
          </div>
        ),
      ],
      marks: {
        ...(widens ? { "data-ask-action-manager": "" } : {}),
        ...(selfDemote ? { "data-ask-action-self-demote": "" } : {}),
      },
      gone: member ? null : t("asks.action.memberGone"),
    };
  }

  const onOff = (on: boolean): Value => ({
    value: on ? "on" : "off",
    label: t(on ? "asks.action.on" : "asks.action.off"),
  });
  const setting = (value: unknown): Value => ({
    value: String(value),
    label:
      typeof value === "boolean"
        ? t(value ? "asks.action.on" : "asks.action.off")
        : String(value),
  });

  function memberPackView(s: Step<"member-pack">): ActionView {
    const member = memberById(s.userId);
    const packValue = (
      pack: { agentCeiling: keyof typeof STOP_LABEL } | null | undefined,
    ): Value =>
      pack
        ? {
            value: pack.agentCeiling,
            label: t("asks.action.packCeiling", {
              stop: t(STOP_LABEL[pack.agentCeiling]),
            }),
          }
        : { value: "none", label: t("asks.action.packNone") };
    // A member's pack is in the full record only (an owner's view).
    const known = member && member.allowedRooms !== undefined;
    const areas = s.pack
      ? (Object.keys(s.pack.areas) as (keyof typeof PACK_AREA_LABEL)[])
      : [];
    return {
      name: member?.name ?? s.userId,
      ...(known ? { current: packValue(member.pack) } : {}),
      requested: packValue(s.pack),
      lines: [
        areas.length > 0 && (
          <div
            key="pack"
            data-ask-action-pack=""
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}
          >
            {areas.map((area) => (
              <span
                key={area}
                style={{
                  display: "inline-flex",
                  gap: 4,
                  padding: "1px 6px",
                  borderRadius: 6,
                  background: "var(--bg-surface)",
                  fontSize: small,
                }}
              >
                <span>{t(PACK_AREA_LABEL[area])}</span>
                <span style={{ color: "var(--text-muted)" }}>
                  {t(LEVEL_LABEL[s.pack!.areas[area]!])}
                </span>
              </span>
            ))}
          </div>
        ),
        s.pack && (
          <div key="hint" style={muted}>
            {t("settings.memberPack.hint")}
          </div>
        ),
      ],
      marks: {},
      gone: member ? null : t("asks.action.memberGone"),
    };
  }

  // The member the ask is for: their own record.
  const self = memberUserId ? memberById(memberUserId) : undefined;

  function preferencesView(s: Step<"member-preferences">): ActionView {
    const label = (key: string, value: unknown): string => {
      if (key === "language")
        return value === null
          ? t("asks.action.notSet")
          : (SUPPORTED_LANGUAGES.find((l) => l.code === value)?.label ??
              (typeof value === "string" ? value : ""));
      if (key === "theme")
        return isThemeId(value)
          ? t(getThemeById(value).displayNameKey)
          : t("asks.action.notSet");
      if (
        value === null &&
        (key === "voiceInput" || key === "voiceOutput" || key === "voiceName")
      )
        return t("asks.action.officeDefault");
      if (key === "voiceInput" || key === "voiceOutput")
        return t(VOICE_ENGINE_LABEL[isVoiceOutput(value) ? value : "browser"]);
      if (typeof value === "boolean")
        return t(value ? "asks.action.on" : "asks.action.off");
      return String(value);
    };
    // The values as they apply: a voice value the member did not pick is the
    // office's or the default, and no theme is none picked. The office's is
    // known for the viewer only.
    const now: Record<string, unknown> | null = self
      ? {
          language: self.language ?? null,
          theme: self.theme ?? null,
          ...resolveVoice(
            self,
            self.id === sessionContext?.userId
              ? sessionContext.officeVoice
              : undefined,
          ),
        }
      : null;
    return {
      name: t("asks.action.yourPreferences"),
      rows: Object.entries(s.set).map(([key, value]) => ({
        key,
        label: t(PREFERENCE_LABEL[key] ?? "asks.action.yourPreferences"),
        ...(now
          ? {
              current: {
                value: String(now[key]),
                label: label(key, now[key]),
              },
            }
          : {}),
        requested: { value: String(value), label: label(key, value) },
      })),
      lines: [],
      marks: {},
      gone: null,
    };
  }

  function memberViewView(s: Step<"member-view">): ActionView {
    const fetchedRooms = Array.isArray(fetched)
      ? (fetched as AccessibleRoomWire[])
      : [];
    const room =
      fetchedRooms.find((r) => r.id === s.roomId) ??
      rooms.find((r) => r.id === s.roomId) ??
      allRooms.find((r) => r.id === s.roomId);
    const lists = self?.hidden
      ? {
          hidden: self.hidden,
          tucked: self.tucked ?? [],
          notif: self.notifRooms ?? [],
          push: self.pushRooms ?? [],
        }
      : null;
    const on = lists
      ? s.list === "shown"
        ? !lists.hidden.includes(s.roomId)
        : lists[s.list].includes(s.roomId)
      : undefined;
    const notified = !!lists?.notif.includes(s.roomId);
    const pushed = !!lists?.push.includes(s.roomId);
    // What the view core does with the room's alerts: hiding or tucking a
    // room stops them, notifications off stops the push, and a push turns
    // notifications on.
    const alertsStop =
      on !== undefined &&
      on !== s.on &&
      ((s.list === "shown" && !s.on) || (s.list === "tucked" && s.on)
        ? notified || pushed
        : s.list === "notif" && !s.on && pushed);
    const notifOn =
      on !== undefined && on !== s.on && s.list === "push" && s.on && !notified;
    const now = lists
      ? roomViewLevel(
          {
            hidden: lists.hidden,
            tucked: lists.tucked,
            notifRooms: lists.notif,
            pushRooms: lists.push,
          },
          s.roomId,
        )
      : undefined;
    const after = levelAfterView(
      s.list,
      s.on,
      now,
      !!lists?.tucked.includes(s.roomId),
    );
    const level = (l: RoomViewLevel): Value => ({
      value: l,
      label: t(LEVEL_NAME[l]),
    });
    return {
      name: room?.name ?? s.roomId,
      ...(now !== undefined ? { current: level(now) } : {}),
      requested: level(after),
      lines: [
        <div key="info" style={muted}>
          {t(LEVEL_MEANING[after])}
        </div>,
        alertsStop && (
          <div key="alerts" style={muted}>
            {t("asks.action.alertsStop")}
          </div>
        ),
        notifOn && (
          <div key="notif" style={muted}>
            {t("asks.action.notifOn")}
          </div>
        ),
      ],
      marks: {
        ...(alertsStop ? { "data-ask-action-alerts-stop": "" } : {}),
        ...(notifOn ? { "data-ask-action-notif-on": "" } : {}),
      },
      gone: room ? null : t("asks.action.roomGone"),
    };
  }

  function officeSettingsView(s: Step<"office-settings">): ActionView {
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
  function browserAccessView(s: Step<"browser-access">): ActionView {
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

  function backupSettingsView(s: Step<"backup-settings">): ActionView {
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

  function signInLinkView(s: Step<"sign-in-link">): ActionView {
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

  // Part 5 of task 3be8a01f: a member's sign-in email set or removed. The
  // address shows in full, as plain text in a Data span that wraps
  // ([data-ask-action-member-email] holds it), with one line by the
  // member's state ([data-ask-action-member-email-hint]): a member who never
  // signed in is signed in by whoever reads that mail; one who signed in
  // before gets a confirmation link. A remove shows neither.
  function memberEmailView(s: Step<"member-email">): ActionView {
    const member = memberById(s.userId);
    const gone = member ? null : t("asks.action.memberGone");
    if (s.email === null)
      return {
        name: member?.name ?? s.userId,
        requested: { value: "none", label: t("asks.action.memberEmailNone") },
        lines: [],
        marks: {},
        gone,
      };
    return {
      name: member?.name ?? s.userId,
      lines: [
        <div
          key="address"
          data-ask-action-member-email=""
          style={{ overflowWrap: "anywhere" }}
        >
          {rich("asks.action.memberEmailTo", { email: <Data>{s.email}</Data> })}
        </div>,
        ...(member
          ? [
              <div
                key="hint"
                style={muted}
                data-ask-action-member-email-hint=""
              >
                {t(
                  member.pendingSignIn
                    ? "asks.action.memberEmailHintNew"
                    : "asks.action.memberEmailHintConfirm",
                )}
              </div>,
            ]
          : []),
      ],
      marks: {},
      gone,
    };
  }

  function memberSessionsView(s: Step<"member-sessions">): ActionView {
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
  function sessionRevokeView(s: Step<"session-revoke">): ActionView {
    const member = memberById(s.userId);
    const session = activeSessions.find(
      (v) => v.userId === s.userId && v.sessionPrefix === s.sessionPrefix,
    );
    const name = session?.device || session?.userAgent || s.sessionPrefix;
    const here = sessionContext?.currentSessionPrefix === s.sessionPrefix;
    return {
      name,
      loading: !activeSessionsLoaded,
      requested: { value: "0", label: t("asks.action.signedOut") },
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
  function linksRevokeView(s: Step<"sign-in-links-revoke">): ActionView {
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
  function linkExtendView(s: Step<"sign-in-link-extend">): ActionView {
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

  // The fields the step names, as the member has them now and as asked: the
  // colour and the ghost shape's name, as the avatar picker titles them.
  function memberAvatarView(s: Step<"member-avatar">): ActionView {
    const member = memberById(s.userId);
    const asked = (color: string, variant: string): Value => {
      const parts = [
        ...(s.avatarColor !== undefined ? [color] : []),
        ...(s.avatarVariant !== undefined ? [variant] : []),
      ];
      return { value: parts.join(" "), label: parts.join(" · ") };
    };
    const now = member
      ? { color: member.avatarColor, variant: member.avatarVariant }
      : null;
    const want = now
      ? {
          color: s.avatarColor ?? now.color,
          variant: s.avatarVariant ?? now.variant,
        }
      : null;
    return {
      name: member?.name ?? s.userId,
      ...(now ? { current: asked(now.color, now.variant) } : {}),
      requested: asked(s.avatarColor ?? "", s.avatarVariant ?? ""),
      lines: [
        now && want && (
          <div
            key="ghosts"
            aria-hidden="true"
            style={{ display: "flex", alignItems: "center", gap: 8 }}
          >
            <GhostGraphic
              variant={now.variant}
              color={now.color}
              size={22}
              animated={false}
            />
            <span>→</span>
            <GhostGraphic
              variant={want.variant}
              color={want.color}
              size={22}
              animated={false}
            />
          </div>
        ),
      ],
      marks: {},
      gone: member ? null : t("asks.action.memberGone"),
    };
  }

  function apiTokenView(s: Step<"api-token">): ActionView {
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

  function apiTokenRevokeView(s: Step<"api-token-revoke">): ActionView {
    const token = (fetched as ApiTokenListRes | undefined)?.apiTokens?.find(
      (row) => row.id === s.tokenId,
    );
    const owner = s.userId === memberUserId ? null : memberById(s.userId);
    return {
      name: token?.name ?? s.tokenId,
      requested: { value: "revoked", label: t("asks.action.tokenRevoked") },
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

  function secretDeleteView(s: Step<"secret-delete">): ActionView {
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
            (
              rooms.find((r) => r.id === id) ??
              allRooms.find((r) => r.id === id)
            )?.name ?? id,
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
      requested: { value: "deleted", label: t("asks.action.secretDeleted") },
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

  function officeAccessView(s: Step<"office-access">): ActionView {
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

  function memberRemoveView(s: Step<"member-remove">): ActionView {
    const member = memberById(s.userId);
    const self = s.userId === memberUserId;
    return {
      name: member?.name ?? s.userId,
      requested: { value: "removed", label: t("asks.action.removed") },
      lines: [
        <div key="note" style={muted}>
          {t("settings.profile.deleteNote")}
        </div>,
        <div key="passes" style={muted}>
          {t("asks.action.removePasses")}
        </div>,
        self && (
          <div key="self" style={{ fontSize: small }}>
            {t("asks.action.removesYou")}
          </div>
        ),
      ],
      marks: self ? { "data-ask-action-self": "" } : {},
      gone: member ? null : t("asks.action.memberGone"),
      goneDone: true,
    };
  }

  // A restore or a delete for good, of a member in Removed members.
  function removedMemberView(
    s: Step<"member-restore"> | Step<"member-purge">,
  ): ActionView {
    const list = (fetched as RemovedMemberListRes | undefined)?.members;
    const removed = list?.find((m) => m.user.id === s.userId);
    const restore = s.kind === "member-restore";
    const date = (at: number) => formatDateTime(language, at, "date");
    // As the page: the agents line only when something passed to the heir.
    const passed = removed?.passed;
    const passedAny =
      !!passed && passed.agents + passed.schedules + passed.webhooks > 0;
    return {
      name: removed?.user.name ?? s.userId,
      requested: restore
        ? { value: "restored", label: t("asks.action.restored") }
        : { value: "purged", label: t("asks.action.purged") },
      lines: [
        removed && (
          <div key="removed" style={muted}>
            {rich("settings.removedMembers.removedOn", {
              date: date(removed.removedAt),
              name: <Data>{removed.removedBy}</Data>,
              expires: date(removed.expiresAt),
            })}
          </div>
        ),
        restore &&
          removed?.heirName &&
          passedAny &&
          (s.agents ? (
            <div key="agents" style={{ fontSize: small }}>
              {rich("settings.removedMembers.moveBack", {
                heir: <Data>{removed.heirName}</Data>,
              })}
            </div>
          ) : (
            <div key="agents" style={{ fontSize: small }}>
              {rich("asks.action.restoreKeepsAgents", {
                heir: <Data>{removed.heirName}</Data>,
              })}
            </div>
          )),
        <div key="hint" style={muted}>
          {restore
            ? t("settings.removedMembers.intro")
            : t("settings.storage.cannotUndo")}
        </div>,
      ],
      marks: {},
      gone: list && !removed ? t("asks.action.notRemoved") : null,
      // Restored or purged by someone else: a restore after a purge fails,
      // but the card cannot tell the two apart.
      goneDone: true,
    };
  }

  // A member's own OS user on or off (task 4088f164): the user now and the
  // one asked for, what the change does, the other members on that user,
  // the last run's failure or warnings, and the box account's password where
  // sudo asks for one, or Close where the change is made. A run or a move
  // that goes on, or a state the root command must refuse, is a blocker.
  function memberOsUserView(s: Step<"member-os-user">): ActionView {
    const member = memberById(s.userId);
    const now = osView;
    const name = member?.name ?? s.userId;
    const off: Value = { value: "off", label: t("asks.action.off") };
    const target = s.osUser ?? now?.newUserName;
    const requested: Value = s.on
      ? target
        ? { value: target, label: target }
        : { value: "on", label: t("asks.action.on") }
      : off;
    const current: Value | undefined = !now
      ? undefined
      : now.osUser
        ? { value: now.osUser.name, label: now.osUser.name }
        : now.state === "off"
          ? off
          : undefined;
    const ownRun = phase === "ran";
    const gone = !member
      ? t("asks.action.memberGone")
      : !now || ownRun || osResult
        ? null
        : !now.support.ok || now.run === null
          ? t("asks.action.osUser.noRun")
          : now.state === "moving"
            ? t("settings.osUser.moving")
            : now.attempt?.status === "running"
              ? t("settings.osUser.runInProgress")
              : s.osUser !== undefined && now.state !== "off"
                ? t("asks.action.osUser.hasOne")
                : !s.on && now.movedIn
                  ? t("asks.action.osUser.movedIn")
                  : null;
    // The other members on the user: the existing user the step names, or
    // the member's own user that an off leaves to them.
    const sharedWith = s.on
      ? s.existing
        ? (now?.candidates?.find((c) => c.name === s.osUser)?.members ?? [])
        : []
      : (now?.sharedWith ?? []);
    const sharedName = s.on ? s.osUser : now?.osUser?.name;
    const failed =
      now &&
      !ownRun &&
      (now.attempt?.status === "failed" || now.attempt?.status === "stopped")
        ? now.attempt
        : null;
    // While the read is out, the field holds its place (most offices ask
    // for a password), so the card does not jump when it comes.
    const askPassword =
      gone === null && !ownRun && !osResult && (!now || now.run === "password");
    return {
      name,
      loading: !now,
      rows: [
        {
          key: "osUser",
          label: t("settings.osUser.title"),
          ...(current ? { current } : {}),
          requested,
        },
      ],
      lines: [
        // An existing user may be one that can become root: the line that
        // says their agents cannot read the office's files is for a new one.
        !(s.on && s.existing) && !osResult && (
          <div key="hint" style={muted}>
            {s.on ? t("settings.osUser.hint") : t("asks.action.osUser.offHint")}
          </div>
        ),
        sharedWith.length > 0 && sharedName && (
          <div key="shared" role="note" style={muted}>
            {s.on
              ? rich("settings.osUser.shared", {
                  members: nameValues(
                    sharedWith.map((m) => m.name),
                    language,
                  ),
                  name: <Data>{sharedName}</Data>,
                })
              : rich("asks.action.osUser.offShared", {
                  members: nameValues(
                    sharedWith.map((m) => m.name),
                    language,
                  ),
                  name: <Data>{sharedName}</Data>,
                })}
          </div>
        ),
        s.on && now?.publicApps && (
          <OsUserPublicApps key="publicApps" apps={now.publicApps} />
        ),
        failed && <FailureRow key="failed" attempt={failed} />,
        osWarned && !ownRun && (
          <WarningRow key="warned" warnings={osWarned.warnings ?? []} />
        ),
        ownRun && (
          <div key="running" role="status" style={{ fontSize: small }}>
            {t(
              s.on ? "settings.osUser.turningOn" : "settings.osUser.turningOff",
            )}
          </div>
        ),
        askPassword && (
          <MaskedInput
            key="password"
            aria-label={t("cards.sudoRequest.password")}
            placeholder={t("cards.sudoRequest.password")}
            value={osPassword}
            disabled={!now}
            onChange={(e) => setOsPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && osPassword !== "") void apply();
            }}
            style={{
              ...dialogInput,
              display: "block",
              marginTop: 6,
              maxWidth: 280,
              // A field the member cannot use yet looks disabled.
              ...(now ? {} : { opacity: 0.6 }),
            }}
          />
        ),
      ],
      marks: ownRun ? { "data-ask-action-started": "" } : {},
      gone,
      noApply: ownRun,
      waiting: !now || (askPassword && osPassword === ""),
      ...(osResult ? { closeAt: osResult.at } : {}),
    };
  }

  function officeUpdateView(s: Step<"office-update">): ActionView {
    const running = updateInfo
      ? (updateInfo.current.release ??
        ("version" in updateInfo.current
          ? updateInfo.current.version
          : updateInfo.current.sha.slice(0, 7)))
      : null;
    const busy = (fetched as { busyAgents?: number } | undefined)?.busyAgents;
    const notes =
      updateInfo?.latest?.tag === s.tag ? updateInfo.latest.url : null;
    const started = phase === "ran";
    return {
      name: "Isomux",
      ...(running ? { current: { value: running, label: running } } : {}),
      loading: !updateInfo,
      requested: { value: s.tag, label: s.tag },
      lines: [
        <div key="restart" style={{ fontSize: small }}>
          {t("settings.update.restartWarning")}
        </div>,
        typeof busy === "number" && (
          <div key="busy" style={muted}>
            {busy === 0
              ? t("settings.update.busyNone")
              : tn("settings.update.busy", busy)}
          </div>
        ),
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
      marks: started ? { "data-ask-action-started": "" } : {},
      gone: null,
    };
  }

  const olderThan = (days: number): Value => ({
    value: String(days),
    label: tn("asks.action.olderThanDays", days),
  });

  function storagePruneView(s: Step<"storage-prune">): ActionView {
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
  function instructionsLineView(s: Step<"instructions-line">): ActionView {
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

  function appPublicView(s: Step<"app-public">): ActionView {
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
      requested: { value: "public", label: t("apps.public.mark") },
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

  function storageCompressView(s: Step<"storage-compress">): ActionView {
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
  function storageRetentionView(s: Step<"storage-retention">): ActionView {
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

  const view = (() => {
    switch (step.kind) {
      case "agent-access":
        return agentAccessView(step);
      case "member-room":
        return memberRoomView(step);
      case "member-role":
        return memberRoleView(step);
      case "member-pack":
        return memberPackView(step);
      case "member-preferences":
        return preferencesView(step);
      case "member-view":
        return memberViewView(step);
      case "office-settings":
        return officeSettingsView(step);
      case "backup-settings":
        return backupSettingsView(step);
      case "sign-in-link":
        return signInLinkView(step);
      case "member-email":
        return memberEmailView(step);
      case "member-sessions":
        return memberSessionsView(step);
      case "sign-in-links-revoke":
        return linksRevokeView(step);
      case "api-token":
        return apiTokenView(step);
      case "api-token-revoke":
        return apiTokenRevokeView(step);
      case "session-revoke":
        return sessionRevokeView(step);
      case "office-access":
        return officeAccessView(step);
      case "member-remove":
        return memberRemoveView(step);
      case "member-restore":
      case "member-purge":
        return removedMemberView(step);
      case "office-update":
        return officeUpdateView(step);
      case "storage-prune":
        return storagePruneView(step);
      case "storage-compress":
        return storageCompressView(step);
      case "whatsapp-route":
      case "discord-route":
      case "telegram-route":
      case "messaging-route":
        return route.viewOf(step);
      case "storage-retention":
        return storageRetentionView(step);
      case "instructions-line":
        return instructionsLineView(step);
      case "member-os-user":
        return memberOsUserView(step);
      case "sign-in-link-extend":
        return linkExtendView(step);
      case "member-avatar":
        return memberAvatarView(step);
      case "browser-access":
        return browserAccessView(step);
      case "app-public":
        return appPublicView(step);
      case "secret-delete":
        return secretDeleteView(step);
    }
  })();

  // A row whose value now is still read: one dimmed block where the value
  // now, the arrow and the value asked go (task ee88b02c). They come at once
  // when it is read, so nothing on the card moves; a block of today's least
  // width wraps only where a short value would.
  const placeholder = (
    <span
      data-ask-action-loading=""
      aria-hidden="true"
      style={{
        display: "inline-block",
        flex: "1 0 4em",
        maxWidth: "min(10em, 100%)",
        height: "0.9em",
        borderRadius: 4,
        background: "var(--bg-surface)",
        alignSelf: "center",
      }}
    />
  );

  const applyStyle = {
    marginTop: 6,
    padding: isMobile ? "8px 14px" : "5px 14px",
    borderRadius: 8,
    border: "none",
    background: "var(--accent-text)",
    color: "var(--bg-base)",
    fontSize: 12,
    fontWeight: 600,
  };

  const canApply =
    (phase === "idle" || phase === "confirming") &&
    !view.waiting &&
    !view.blocked;
  const applyControl = (
    <button
      type="button"
      ref={applyButton}
      data-ask-action-apply=""
      {...(phase === "confirming" ? { "data-ask-action-confirm": "" } : {})}
      disabled={!canApply}
      // The confirm ends when the button loses focus, as on the pages: a
      // click after the member moved on asks again (a prune previews
      // again).
      onBlur={() => {
        if (phase !== "confirming") return;
        setPhase("idle");
        setPreview(null);
      }}
      // Keep the focus on the armed button: Safari clears the focus on a
      // mousedown on a button, and that blur would end the confirm before
      // the second click lands.
      onMouseDown={(e) => {
        if (phase === "confirming") e.preventDefault();
      }}
      onClick={() => void apply()}
      style={{
        ...applyStyle,
        cursor: canApply ? "pointer" : "default",
        opacity: canApply ? 1 : 0.6,
      }}
    >
      {phase !== "confirming"
        ? t(actionButtonKey(step))
        : preview && step.kind === "storage-prune"
          ? t("settings.storage.deleteCount", {
              count: formatNumber(language, preview.candidates.length),
              target: categoryLabel(t, step.target).toLowerCase(),
            })
          : t("common.confirmQuestion")}
    </button>
  );

  return (
    <div
      data-ask-action=""
      {...(view.current
        ? { "data-ask-action-current": view.current.value }
        : {})}
      {...(view.requested
        ? { "data-ask-action-requested": view.requested.value }
        : {})}
      {...view.marks}
      {...(view.gone !== null ? { "data-ask-action-gone": "" } : {})}
      style={{
        marginTop: 8,
        padding: isMobile ? "8px 10px" : "6px 10px",
        borderRadius: 8,
        border: "1px solid var(--border-subtle)",
        fontSize,
        lineHeight: 1.5,
        color: "var(--text-primary)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          columnGap: 8,
          alignItems: "baseline",
        }}
      >
        <span {...noTranslate()} style={{ fontWeight: 600 }}>
          {view.name}
        </span>
        {!view.current && view.requested && view.loading ? (
          placeholder
        ) : (
          <>
            {view.current && (
              <span
                data-ask-action-from=""
                style={{ color: "var(--text-muted)" }}
              >
                {view.current.label}
              </span>
            )}
            {view.current && <span aria-hidden="true">→</span>}
            {view.requested && (
              <span data-ask-action-to="" style={{ fontWeight: 600 }}>
                {view.requested.label}
              </span>
            )}
          </>
        )}
      </div>
      {view.rows?.map((row) => (
        <div
          key={row.key}
          data-ask-action-key={row.key}
          {...(row.current
            ? { "data-ask-action-current": row.current.value }
            : {})}
          data-ask-action-requested={row.requested.value}
          style={{ marginTop: 2 }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              columnGap: 8,
              alignItems: "baseline",
            }}
          >
            <span>{row.label}</span>
            {!row.current && view.loading ? (
              placeholder
            ) : (
              <>
                {row.current && !sameValue(row.current, row.requested) && (
                  <>
                    <span
                      {...noTranslate()}
                      style={{
                        color: "var(--text-muted)",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {row.current.label}
                    </span>
                    <span aria-hidden="true">→</span>
                  </>
                )}
                <span
                  {...noTranslate()}
                  style={{ fontWeight: 600, overflowWrap: "anywhere" }}
                >
                  {row.requested.label}
                </span>
              </>
            )}
          </div>
          {row.hint && (
            <div data-ask-action-hint="" style={muted}>
              {row.hint}
            </div>
          )}
        </div>
      ))}
      {view.lines}
      {view.beforeApply}
      {view.closeAt !== undefined && view.gone === null ? (
        <button
          type="button"
          data-ask-action-seen=""
          disabled={closing}
          onClick={() => void closeSeen(view.closeAt!)}
          style={{
            ...applyStyle,
            cursor: closing ? "default" : "pointer",
            opacity: closing ? 0.6 : 1,
          }}
        >
          {t("common.close")}
        </button>
      ) : view.blocked !== undefined ? (
        // The line goes beside the dimmed Apply, so the card keeps its shape
        // when the browser goes offline or comes back.
        <div style={{ display: "flex", alignItems: "center", columnGap: 10 }}>
          {applyControl}
          {view.blocked && (
            <div
              data-ask-action-blocker=""
              style={{ ...blocker, marginTop: 6, minWidth: 0 }}
            >
              {view.blocked}
            </div>
          )}
        </div>
      ) : view.gone !== null ? (
        view.goneDone ? (
          <div style={muted}>{view.gone}</div>
        ) : (
          <div data-ask-action-blocker="" style={blocker}>
            {view.gone}
          </div>
        )
      ) : view.noApply ||
        (step.kind === "office-update" && phase === "ran") ? null : (
        applyControl
      )}
      {error && (
        <div
          role="alert"
          style={{ marginTop: 6, color: "var(--red-text)", fontSize: small }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
