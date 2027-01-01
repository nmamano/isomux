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
// What each kind draws is in ask-action-members.tsx,
// ask-action-member-os-user.tsx, ask-action-sign-in.tsx and
// ask-action-office.tsx; the outside-channel route cards (whatsapp-route,
// discord-route, telegram-route, messaging-route, messaging-route-delete,
// messaging-disconnect) are in ask-action-routes.tsx.
// Task 2ff2729f: the ages of the daily automatic cleanup
// (storage-retention).
// Task 8852553c: a member's sign-in link given another 3 days
// (sign-in-link-extend) and a member's avatar (member-avatar).
// Task 2f2a947a: the office's sign-in settings (email-sign-in, mail-settings,
// mail-remove and the company-* kinds), in ask-action-office-sign-in.tsx.
// Task e45ae707: one credential of a Claude or Codex account removed
// (provider-remove), push turned off for one device (push-device-off) and
// rooms put first among the member's tabs (room-order).

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { apiFetch, ApiError } from "../api.ts";
import { errorText } from "../error-text.ts";
import { useAppState, useDispatch, type AskResult } from "../store.tsx";
import { updateScreen } from "../update-watch.ts";
import { unsubscribeIfDevice } from "../push-subscription.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import type { ActionStepRequest } from "../../shared/types.ts";
import type {
  CompanyAccessChangeWire,
  CompanySignInWire,
  CompressResultWire,
  MemberOsUserWire,
  PrunePlanWire,
  PruneResultWire,
  PushDevicesRes,
} from "../../shared/contract-shapes.ts";
import { categoryLabel } from "../components/StoragePane.tsx";
import {
  OS_USER_POLL_CAP_MS,
  OS_USER_POLL_MS,
  runErrorLine,
} from "../components/MemberOsUserSection.tsx";
import type {
  AppOsUserReach,
  InviteWire,
  SessionWire,
} from "../../shared/types.ts";
import { formatNumber } from "../../shared/i18n/number.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  actionTextStyles,
  memberById as memberOf,
  NOT_KNOWN,
  type ActionContext,
  type Row,
  type Stacked,
  type Step,
  type Value,
} from "./ask-action-view.ts";
import {
  openFilesStop,
  useOwnChangesReread,
} from "../components/OwnChanges.tsx";
import { HELD_GRAY, HeldValue } from "../components/HeldBar.tsx";
import { AFTER_FLEX, CutLine } from "./CutLine.tsx";
import { menuHeight } from "./ask-action-menu.tsx";
import { useRouteAsk } from "./ask-action-routes.tsx";
import type { MemberBrowserStatus } from "../../shared/browser-extension-protocol.ts";
import { memberOsUserView } from "./ask-action-member-os-user.tsx";
import {
  agentAccessView,
  memberAvatarView,
  memberEmailView,
  memberPackView,
  memberRemoveView,
  memberRoleView,
  memberRoomView,
  memberViewAllView,
  memberViewView,
  preferencesView,
  removedMemberView,
  roomOrderView,
} from "./ask-action-members.tsx";
import {
  officeSignInPath,
  officeSignInView,
} from "./ask-action-office-sign-in.tsx";
import {
  changesOf,
  CompanyChangesQuestion,
} from "../components/CompanyChangesQuestion.tsx";
import {
  appPublicView,
  backupSettingsView,
  browserAccessView,
  instructionsLineView,
  officeAccessView,
  officeSettingsView,
  officeUpdateView,
  storageCompressView,
  storagePruneView,
  storageRetentionView,
} from "./ask-action-office.tsx";
import {
  apiTokenRevokeView,
  apiTokenView,
  linkExtendView,
  linksRevokeView,
  memberSessionsView,
  providerRemoveView,
  pushChoices,
  pushChosen,
  pushDeviceOffView,
  secretDeleteView,
  sessionRevokeView,
  signInLinkView,
} from "./ask-action-sign-in.tsx";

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
    case "room-order":
    case "email-sign-in":
    case "mail-settings":
    case "company-sign-in":
    case "company-accounts-only":
    case "company-access":
    case "company-account-mark":
      return "asks.action.apply";
    // The settings page's own label.
    case "mail-remove":
      return "settings.mail.turnOff";
    case "company-account-remove":
      return "asks.action.button.companyAccountRemove";
    case "messaging-route-delete":
      return "asks.action.button.routeDelete";
    // The Messages page's own labels.
    case "messaging-disconnect":
      return step.app === "whatsapp"
        ? "integrations.whatsapp.unlink"
        : "integrations.discord.disconnect";
    // The Model providers page's own labels.
    case "provider-remove":
      return step.credential === "sign-in"
        ? "common.signOut"
        : step.credential === "api-key"
          ? "settings.signIn.apiKeyRemove"
          : "integrations.remove";
    case "push-device-off":
      return "asks.action.button.pushOff";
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
  // A step on the member's own browsers, accounts or devices reads the
  // viewer's, so only the member the ask is for reads them.
  const isMember =
    memberUserId !== undefined && sessionContext?.userId === memberUserId;
  const browserMember = step.kind === "browser-access" && isMember;
  // The viewer's own devices.
  const pushPath = () => {
    const name = memberUserId && memberOf(users, memberUserId)?.name;
    return name ? `/api/users/${encodeURIComponent(name)}/push-devices` : null;
  };
  // The settings the state does not carry, read when the card shows: the
  // office settings (again on each office settings change), the backup
  // settings, the member's rooms, hidden ones included, the access settings,
  // the tokens of a token's owner, the secrets of a secret's scope, and the
  // member's own provider accounts and push devices.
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
                          : step.kind === "provider-remove" && isMember
                            ? "/api/me/provider-accounts"
                            : step.kind === "push-device-off" && isMember
                              ? pushPath()
                              : officeSignInPath(
                                  step,
                                  (id) => memberOf(users, id)?.name,
                                );
  const [fetched, setFetched] = useState<unknown>(undefined);
  // The path whose read last ended, answered or failed.
  const [readEnded, setReadEnded] = useState<string | null>(null);
  // Counts up to read again: after a refused Apply of a browser-access,
  // push-device-off or sign-in step, at the confirm of an office update and
  // while open files hold it back, and while the browser of a browser-access
  // step has not told its setting.
  const [reads, setReads] = useState(0);
  // The same for readAgain, which drops a call while a read is out.
  const [again, setAgain] = useState({ count: 0, out: true });
  const readAgain = useCallback(
    () => setAgain((a) => (a.out ? a : { count: a.count + 1, out: true })),
    [],
  );
  // A refused Apply of a browser-access or sign-in step: the values shown may
  // be old, so Apply waits for the next read.
  const [stale, setStale] = useState(false);
  const route = useRouteAsk({ step, memberUserId, isMobile });
  const [pushPick, setPushPick] = useState<string | null>(null);
  const pushDevice =
    step.kind === "push-device-off"
      ? pushChosen(pushChoices(fetched, step), pushPick)
      : null;
  const roomsKey =
    step.kind === "member-view"
      ? [...rooms, ...allRooms].map((r) => r.id).join(" ")
      : "";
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
        setAgain((a) => ({ ...a, out: false }));
        setStale(false);
        setReadEnded(read);
      });
    return () => {
      live = false;
    };
    // appOsUser: a new value on the ask can be newer than the last read.
    // roomsKey: a room opened or closed, for a member-view step.
  }, [read, office, reads, again.count, appOsUser, roomsKey]);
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
  // Files that are not committed hold an update back: the card asks the office
  // again until they are, and a confirm ends here, because a button that gets
  // disabled loses the focus with no blur.
  const filesStop = step.kind === "office-update" && openFilesStop(updateInfo);
  useOwnChangesReread(
    filesStop && sessionContext?.role === "owner" && phase !== "ran",
    readAgain,
  );
  if (filesStop && phase === "confirming") setPhase("idle");
  // A prune's dry run, from its first click.
  const [preview, setPreview] = useState<PrunePlanWire | null>(null);
  // Nil's UI rule (AGENTS.md, 2026-11-05): a destructive Apply asks again
  // before it runs, as the card has no Undo: a removal, a delete for good, a
  // prune, a sign-out, a revoke, a secret, a messaging route, an app
  // disconnected, an account's credential, push on a device, a room access
  // taken away, an owner made a member, an app opened to everyone, the mail
  // account, company sign-in turned off, a company account or its mark, and an
  // update (its restart cuts every turn, with no way back). A prune's first
  // click is its preview. The others run on the first click: the card already
  // shows what they change.
  const confirms =
    step.kind === "member-remove" ||
    step.kind === "member-purge" ||
    step.kind === "storage-prune" ||
    step.kind === "member-sessions" ||
    step.kind === "session-revoke" ||
    step.kind === "sign-in-links-revoke" ||
    step.kind === "api-token-revoke" ||
    step.kind === "secret-delete" ||
    step.kind === "messaging-route-delete" ||
    step.kind === "messaging-disconnect" ||
    step.kind === "provider-remove" ||
    step.kind === "push-device-off" ||
    step.kind === "office-update" ||
    step.kind === "app-public" ||
    step.kind === "mail-remove" ||
    step.kind === "company-account-remove" ||
    step.kind === "company-account-mark" ||
    (step.kind === "company-sign-in" && !step.enabled) ||
    (step.kind === "member-room" && !step.grant) ||
    (step.kind === "member-role" && step.role === "member");
  const [error, setError] = useState<string | null>(null);
  // What a company sign-in step does to the members, which the server wants
  // confirmed (409 "changes_access"): the question is in the place of Apply.
  // Of one step: after an edit the numbers say nothing.
  const [asked, setAsked] = useState<{
    of: string;
    changes: CompanyAccessChangeWire;
  } | null>(null);
  const stepKey = JSON.stringify(step);
  const changes = asked?.of === stepKey ? asked.changes : null;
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
      // The owner may have committed since the card read: the server reads the
      // own changes to the code again for this.
      if (step.kind === "office-update") setReads((n) => n + 1);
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
      setError(errorText(t, err));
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
      if (!stale) setError(errorText(t, err));
    } finally {
      setClosing(false);
    }
  }

  // The body of a company sign-in step's Apply: the version of the values that
  // the card shows, and the changes that the owner confirmed.
  function companyBody(confirm: CompanyAccessChangeWire | undefined) {
    const confirmed = confirm ? { confirm } : {};
    if (step.kind === "company-access")
      return {
        version: (fetched as CompanySignInWire | undefined)?.access.version,
        ...confirmed,
      };
    return step.kind === "company-sign-in" && confirm ? confirmed : undefined;
  }

  async function apply(confirm?: CompanyAccessChangeWire) {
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
                  : pushDevice
                    ? { deviceId: pushDevice.id }
                    : companyBody(confirm))),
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
      if (pushDevice)
        void unsubscribeIfDevice(
          pushDevice.id,
          (fetched as PushDevicesRes).publicKey,
        );
      setAsked(null);
      setPhase("ran");
    } catch (err) {
      running.current = false;
      setPhase("idle");
      setPreview(null);
      const cost = changesOf(err);
      setAsked(cost && { of: stepKey, changes: cost });
      if (cost) return;
      // Read again: the owner decides on the values of now.
      if (officeSignInPath(step, (id) => id)) {
        setStale(true);
        setReads((n) => n + 1);
        if (err instanceof ApiError && err.code === "changed") {
          setError(t("asks.action.companyChanged"));
          return;
        }
      }
      // The setting may have changed since the card read it.
      if (step.kind === "browser-access") {
        setStale(true);
        setReads((n) => n + 1);
      }
      // The device may be gone.
      if (step.kind === "push-device-off") setReads((n) => n + 1);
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
          : errorText(t, err),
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

  // The member the ask is for: their own record.
  const self = memberUserId ? memberById(memberUserId) : undefined;

  const olderThan = (days: number): Value => ({
    value: String(days),
    label: tn("asks.action.olderThanDays", days),
  });

  const ctx: ActionContext = {
    activeSessions,
    activeSessionsLoaded,
    agents,
    allRooms,
    appOsUser,
    askingAgentId,
    blocker,
    browser,
    browserMember,
    drawnAt,
    fetched,
    i18n,
    invitesList,
    invitesLoaded,
    isMember,
    isMobile,
    language,
    managerLine,
    managerUserId,
    memberById,
    memberUserId,
    muted,
    olderThan,
    onOff,
    osPassword,
    osResult,
    osView,
    osWarned,
    phase,
    preview,
    pushPick,
    read,
    readEnded,
    readAgain,
    rich,
    rooms,
    self,
    sessionContext,
    setOsPassword,
    setPushPick,
    setting,
    small,
    stale,
    t,
    tn,
    updateInfo,
    users,
  };
  const view = (() => {
    switch (step.kind) {
      case "agent-access":
        return agentAccessView(ctx, step);
      case "member-room":
        return memberRoomView(ctx, step);
      case "member-role":
        return memberRoleView(ctx, step);
      case "member-pack":
        return memberPackView(ctx, step);
      case "member-preferences":
        return preferencesView(ctx, step);
      case "member-view":
        return "allRooms" in step
          ? memberViewAllView(ctx, step)
          : memberViewView(ctx, step);
      case "office-settings":
        return officeSettingsView(ctx, step);
      case "backup-settings":
        return backupSettingsView(ctx, step);
      case "sign-in-link":
        return signInLinkView(ctx, step);
      case "member-email":
        return memberEmailView(ctx, step);
      case "member-sessions":
        return memberSessionsView(ctx, step);
      case "sign-in-links-revoke":
        return linksRevokeView(ctx, step);
      case "api-token":
        return apiTokenView(ctx, step);
      case "api-token-revoke":
        return apiTokenRevokeView(ctx, step);
      case "session-revoke":
        return sessionRevokeView(ctx, step);
      case "office-access":
        return officeAccessView(ctx, step);
      case "member-remove":
        return memberRemoveView(ctx, step);
      case "member-restore":
      case "member-purge":
        return removedMemberView(ctx, step);
      case "office-update":
        return officeUpdateView(ctx, step);
      case "storage-prune":
        return storagePruneView(ctx, step);
      case "storage-compress":
        return storageCompressView(ctx, step);
      case "whatsapp-route":
      case "discord-route":
      case "telegram-route":
      case "messaging-route":
      case "messaging-route-delete":
      case "messaging-disconnect":
        return route.viewOf(step);
      case "storage-retention":
        return storageRetentionView(ctx, step);
      case "instructions-line":
        return instructionsLineView(ctx, step);
      case "member-os-user":
        // apply reads a ref, and the view calls it on a key press only.
        // eslint-disable-next-line react-hooks/refs
        return memberOsUserView(ctx, step, apply);
      case "sign-in-link-extend":
        return linkExtendView(ctx, step);
      case "member-avatar":
        return memberAvatarView(ctx, step);
      case "browser-access":
        return browserAccessView(ctx, step);
      case "app-public":
        return appPublicView(ctx, step);
      case "secret-delete":
        return secretDeleteView(ctx, step);
      case "provider-remove":
        return providerRemoveView(ctx, step);
      case "push-device-off":
        return pushDeviceOffView(ctx, step);
      case "room-order":
        return roomOrderView(ctx, step);
      case "email-sign-in":
      case "mail-settings":
      case "mail-remove":
      case "company-sign-in":
      case "company-accounts-only":
      case "company-access":
      case "company-account-remove":
      case "company-account-mark":
        return officeSignInView(ctx, step);
    }
  })();

  // A row whose value now is still read: gray where the value now, the arrow and
  // the value asked go (task ee88b02c). They come at once when it is read, so
  // nothing on the card moves. A switch comes from the other side, so its words
  // lay out unseen and wrap as they will. Another value has one block, of
  // today's least width: it wraps only where a short value would.
  const placeholder = (requested: Value) => {
    const word = (text: string, look?: CSSProperties) => (
      <span style={{ ...look, position: "relative" }}>
        <span style={{ visibility: "hidden" }}>{text}</span>
        <span
          style={{
            position: "absolute",
            inset: "calc(50% - 0.45em) 0",
            borderRadius: 4,
            background: HELD_GRAY,
          }}
        />
      </span>
    );
    // By the word: the kinds of cards name the two values each their way.
    const to = [true, false].find((on) => onOff(on).label === requested.label);
    return to !== undefined ? (
      <span
        data-ask-action-loading=""
        aria-hidden="true"
        style={{ display: "contents" }}
      >
        {word(onOff(!to).label)}
        <span style={{ visibility: "hidden" }}>→</span>
        {word(requested.label, { fontWeight: 600 })}
      </span>
    ) : (
      <span
        data-ask-action-loading=""
        aria-hidden="true"
        style={{
          display: "flex",
          alignItems: "center",
          flex: "1 0 4em",
          maxWidth: "min(10em, 100%)",
          // One line of the text, also where it wraps to a line of its own.
          height: "1.5em",
          alignSelf: "center",
        }}
      >
        <span
          style={{
            flex: 1,
            height: "0.9em",
            borderRadius: 4,
            background: HELD_GRAY,
          }}
        />
      </span>
    );
  };

  // The two lines of a stacked value (ActionView.stacked, Row.stacked).
  const place = { flex: "1 1 0", minWidth: 0 } as const;
  const stackedLines = (
    stacked: Stacked,
    label: ReactNode,
    current: Value | undefined,
    requested: Value | undefined,
    // The name line's own marks.
    marked = false,
    named: Row["named"] = {},
  ) => {
    const cut = (value: Value | undefined, look: CSSProperties, mark = {}) =>
      value?.label ? (
        <CutLine isMobile={isMobile}>
          <span {...mark} {...noTranslate()} style={look}>
            {value.label}
          </span>
        </CutLine>
      ) : view.loading ? (
        <HeldValue width="60%" />
      ) : (
        <span style={look}>{NOT_KNOWN}</span>
      );
    // Names whole, and the rest of the list after them. Only the names say
    // where the line wraps, and the rest has its place also with nothing in it.
    const withNames = (
      names: string | undefined,
      rest: ReactNode,
      look: CSSProperties,
      comma: boolean,
      mark = {},
    ) => (
      <div style={{ display: "flex", flexWrap: "wrap", columnGap: "0.3em" }}>
        {names && (
          <span
            {...noTranslate()}
            style={{ ...look, maxWidth: "100%", overflowWrap: "anywhere" }}
          >
            <span {...mark}>{names}</span>
            <span
              aria-hidden="true"
              style={comma ? undefined : { visibility: "hidden" }}
            >
              ,
            </span>
          </span>
        )}
        {rest ?? (
          <span style={{ flex: AFTER_FLEX, minWidth: 0, minHeight: "1.5em" }} />
        )}
      </div>
    );
    // A list of which the step names some. Its names hold their place, unseen,
    // under what the read tells.
    const listed = (
      value: Value | undefined,
      own: string,
      look: CSSProperties,
    ) => {
      const rest = value ? (
        value.label && (
          <CutLine isMobile={isMobile} after>
            <span {...noTranslate()} style={look}>
              {value.label}
            </span>
          </CutLine>
        )
      ) : (
        <span style={{ flex: AFTER_FLEX, minWidth: 0 }}>
          <HeldValue width="60%" />
        </span>
      );
      return (
        <div style={{ display: "grid" }}>
          <div
            data-ask-held-value=""
            aria-hidden="true"
            style={{ gridArea: "1 / 1", minWidth: 0, visibility: "hidden" }}
          >
            {withNames(own, null, look, true)}
          </div>
          <div style={{ gridArea: "1 / 1", minWidth: 0 }}>
            {withNames(value ? value.first : own, rest || null, look, !!rest, {
              "data-ask-first": "",
            })}
          </div>
        </div>
      );
    };
    const nowLook = { color: "var(--text-muted)" };
    const askedLook = { fontWeight: 600 };
    // A list that waits for the read has an empty value.
    const asked = requested?.label || requested?.first ? requested : undefined;
    const askedMark = marked ? { "data-ask-action-to": "" } : {};
    const lineStyle = { display: "flex", columnGap: 8, alignItems: "baseline" };
    return (
      <>
        <div data-ask-line="now" style={lineStyle}>
          <span style={{ maxWidth: "60%", overflowWrap: "anywhere" }}>
            {label}
          </span>
          <div style={place}>
            {named.current
              ? listed(current, named.current, nowLook)
              : cut(
                  current,
                  nowLook,
                  marked ? { "data-ask-action-from": "" } : {},
                )}
          </div>
        </div>
        <div data-ask-line="asked" style={lineStyle}>
          <span aria-hidden="true">→</span>
          <div style={place}>
            {named.requested ? (
              listed(asked, named.requested, askedLook)
            ) : stacked === "read" ? (
              cut(asked, askedLook, askedMark)
            ) : (
              <span
                {...askedMark}
                {...noTranslate()}
                style={{ ...askedLook, overflowWrap: "anywhere" }}
              >
                {requested?.label}
              </span>
            )}
          </div>
        </div>
      </>
    );
  };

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

  // What only the read of the card tells, over the foot that Apply is in: the
  // foot keeps its height, unseen.
  const refusal = view.gone === null && !view.noApply && view.refusal;
  const covered = !!refusal || (view.gone !== null && !!view.goneFromRead);

  const canApply =
    (phase === "idle" || phase === "confirming") &&
    !covered &&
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

  const goneLine = view.goneDone ? (
    <div style={muted}>{view.gone}</div>
  ) : (
    <div data-ask-action-blocker="" style={blocker}>
      {view.gone}
    </div>
  );
  const foot =
    view.closeAt !== undefined && view.gone === null ? (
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
    ) : view.gone !== null && !covered ? (
      goneLine
    ) : view.noApply ||
      (step.kind === "office-update" && phase === "ran") ? null : changes ? (
      <CompanyChangesQuestion
        changes={changes}
        busy={phase === "running"}
        onConfirm={() => void apply(changes)}
        onCancel={() => setAsked(null)}
      />
    ) : (
      applyControl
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
      {view.stacked ? (
        <div data-ask-action-name="">
          {stackedLines(
            view.stacked,
            <span {...noTranslate()} style={{ fontWeight: 600 }}>
              {view.name}
            </span>,
            view.current,
            view.requested,
            true,
          )}
        </div>
      ) : (
        <div
          data-ask-action-name=""
          {...(view.menuLine ? { "data-ask-action-menu-line": "" } : {})}
          style={{
            display: "flex",
            flexWrap: "wrap",
            columnGap: 8,
            alignItems: view.menuLine ? "center" : "baseline",
            minHeight: view.menuLine ? menuHeight(isMobile) : undefined,
          }}
        >
          <span
            {...noTranslate()}
            style={{
              fontWeight: 600,
              ...(typeof view.name === "string"
                ? {}
                : // One line with the menu, whose label is what gets cut.
                  {
                    display: "flex",
                    alignItems: "center",
                    minWidth: 0,
                    whiteSpace: "pre",
                  }),
            }}
          >
            {view.name}
          </span>
          {!view.current && view.requested && view.loading ? (
            placeholder(view.requested)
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
      )}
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
          {row.stacked ? (
            stackedLines(
              row.stacked,
              row.label,
              row.current,
              row.requested,
              false,
              row.named,
            )
          ) : (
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
                placeholder(row.requested)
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
          )}
          {row.hint && (
            <div data-ask-action-hint="" style={muted}>
              {row.hint}
            </div>
          )}
        </div>
      ))}
      {view.lines}
      <div style={covered ? { display: "grid" } : undefined}>
        <div
          {...(covered
            ? { "data-ask-action-held-foot": "", "aria-hidden": true }
            : {})}
          style={
            covered
              ? { gridArea: "1 / 1", minWidth: 0, visibility: "hidden" }
              : undefined
          }
        >
          {view.beforeApply}
          {foot}
        </div>
        {covered && (
          <div style={{ gridArea: "1 / 1", minWidth: 0 }}>
            {refusal ? (
              <div
                data-ask-action-refusal=""
                data-ask-action-blocker=""
                style={blocker}
              >
                {refusal}
              </div>
            ) : (
              goneLine
            )}
          </div>
        )}
      </div>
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
