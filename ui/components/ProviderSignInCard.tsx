import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { apiFetch, ApiError } from "../api.ts";
import type {
  EnvVariableSource,
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
  ProviderAccountsWire,
  ProviderLoginQueueWire,
  ProviderLoginStartRes,
} from "../../shared/types.ts";
import { cardStyle, hint } from "./access-shared.tsx";
import { dialogSaveBtn, filledSecondaryBtn } from "./dialog-styles.ts";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { useDispatch } from "../store.tsx";
import { useCan } from "../hooks/useCan.ts";
import type { Translator } from "../../shared/i18n/translate.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import {
  ConfirmRemoveButton,
  PairLabel,
  ProviderRowHead,
  actionRowStyle,
  actionsStyle,
} from "./provider-row.tsx";
import { Reserved } from "./Reserved.tsx";
import { HelpTip } from "../integrations/kit.tsx";
import { Data } from "./Data.tsx";
import { useClaudeCloudEntry } from "./ClaudeCloudEntry.tsx";
import {
  drawnProviderRow,
  getProviderLayout,
  setProviderLayout,
  type ProviderRow,
} from "../device-settings.ts";

// Not a component (it labels a button inside one), so it takes the translator
// rather than reaching for the hook.
export function signOutButtonLabel(i18n: Translator, pending: boolean): string {
  return pending
    ? i18n.t("settings.signIn.signingOut")
    : i18n.t("settings.signIn.confirmSignOut");
}

// The member who holds the queue shows as Data; the provider is a product name.
function sharedLoginQueueMessage(
  i18n: UiTranslator,
  provider: string,
  queue: ProviderLoginQueueWire,
  now = Date.now(),
): ReactNode {
  const minutes = Math.floor(Math.max(0, now - queue.startedAt) / 60_000);
  const name = <Data>{queue.holderName}</Data>;
  return minutes < 1
    ? i18n.rich("settings.signIn.queueHeldUnderMinute", { name, provider })
    : i18n.richN("settings.signIn.queueHeldMinutes", minutes, {
        name,
        provider,
      });
}

// Another member's own sign-ins, on an owner's card (task f183fac3): the
// card calls the member's routes, and since no push reaches the owner, it
// hands each start's answer to `started` and reads the member's sign-ins
// again after every other request. Nothing of the member's enters the
// owner's own store.
export type MemberSignIns = {
  username: string;
  // The member's provider-accounts route.
  base: string;
  started: (account: ProviderAccountWire) => void;
  reread: () => Promise<void>;
};

// `scopes` picks which of the two sign-in scopes this card shows. The
// Integrations page renders one scope per tab, while the log view's inline
// card still shows both, so the default stays the full pair.
export function ProviderSignInCard({
  provider,
  accounts,
  loaded = accounts.length > 0,
  canCancelSharedLogin = false,
  canChangeOffice = false,
  onStartNewConversation,
  showTitle = true,
  scopes = ["office", "personal"],
  style,
  pageLook = false,
  compact = false,
  footer,
  member,
}: {
  provider: ProviderAccountProvider;
  accounts: ProviderAccountWire[];
  loaded?: boolean;
  canCancelSharedLogin?: boolean;
  // Only an owner signs the office account in or out (Nil, 2026-10-14).
  canChangeOffice?: boolean;
  onStartNewConversation?: () => Promise<void>;
  showTitle?: boolean;
  scopes?: readonly ProviderAccountScope[];
  // The Integrations page lays the card flat inside its own card.
  style?: CSSProperties;
  // The Integrations page's short look (task 92c30c31): the provider's mark,
  // its name, its status and its own buttons (a Test per sign-in too), then the
  // set-up buttons in one row, and what a button opens under them. The lines
  // are the same in every settled state (task 6f4b6fd9). The panel around it
  // says who the sign-ins are for. The log view's card keeps its plain look.
  pageLook?: boolean;
  // The chat card's look: the scope line names the sign-in, with no hint
  // paragraph under it.
  compact?: boolean;
  // At the card's end, after the API-key note.
  footer?: ReactNode;
  // The member whose personal sign-ins an owner's card shows.
  member?: MemberSignIns;
}) {
  const title = provider === "codex" ? "Codex" : "Claude";
  return (
    <section
      data-provider-card={provider}
      style={{ ...cardStyle, marginTop: 14, ...style }}
    >
      {showTitle && !pageLook && (
        <h5 style={{ margin: "0 0 12px" }}>{title}</h5>
      )}
      {scopes.map((scope, index) => (
        <ProviderScopeConnection
          key={scope}
          provider={provider}
          scope={scope}
          hideTopBorder={index === 0 && (!showTitle || pageLook)}
          account={accounts.find(
            (candidate) =>
              candidate.provider === provider && candidate.scope === scope,
          )}
          loaded={loaded}
          canCancelSharedLogin={canCancelSharedLogin}
          readOnly={scope === "office" && !canChangeOffice}
          onStartNewConversation={onStartNewConversation}
          pageLook={pageLook}
          compact={compact}
          member={member}
        />
      ))}
      {footer}
    </section>
  );
}

// One sentence per source: a source word inside one sentence does not
// translate.
const API_KEY_SOURCE_LINE = {
  server: "settings.signIn.envKey.server",
  office_variable: "settings.signIn.envKey.officeVariable",
  office_secret: "settings.signIn.envKey.officeSecret",
  member_variable: "settings.signIn.envKey.memberVariable",
  member_secret: "settings.signIn.envKey.memberSecret",
} as const satisfies Record<EnvVariableSource, string>;

const scopeLineStyle: CSSProperties = { fontSize: 12, fontWeight: 650 };

const signInRowStyle: CSSProperties = {
  margin: "12px 0",
  display: "flex",
  alignItems: "center",
  gap: 12,
  flexWrap: "wrap",
};

const connectedRowStyle: CSSProperties = {
  marginTop: 12,
  display: "flex",
  alignItems: "center",
  gap: 12,
  flexWrap: "wrap",
};

const keepWidth: CSSProperties = { flexShrink: 0, whiteSpace: "nowrap" };

// A long label on a narrow page ends in an ellipsis: the account buttons stay
// on one line.
const shrinks: CSSProperties = {
  flex: "0 1 auto",
  minWidth: 0,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};
// As tall as the bordered buttons that can take its place.
const pageSignInStyle: CSSProperties = {
  ...shrinks,
  border: "1px solid transparent",
};

function ProviderScopeConnection({
  provider,
  scope,
  account,
  loaded,
  canCancelSharedLogin,
  readOnly,
  onStartNewConversation,
  hideTopBorder = false,
  pageLook,
  compact,
  member,
}: {
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  account?: ProviderAccountWire;
  loaded: boolean;
  canCancelSharedLogin: boolean;
  // Status and Test only: no sign-in, no sign-out.
  readOnly: boolean;
  onStartNewConversation?: () => Promise<void>;
  hideTopBorder?: boolean;
  pageLook: boolean;
  compact: boolean;
  member?: MemberSignIns;
}) {
  const i18n = useI18n();
  const { t, rich } = i18n;
  // A pack that gives environment at read: the status only, with no sign-in
  // or sign-out controls.
  const environmentWrite = useCan("environment", "write");
  const dispatch = useDispatch();
  // The request this card runs, and its reason once it failed. The sign-in
  // itself is the server's: the card draws it from account.login, which the
  // push keeps current (task da3fcc0b). A new request replaces the last.
  const [request, setRequest] = useState<SignInRequest | null>(null);
  // The server's push can end an action on screen (a sign-out shows the
  // Sign in button) before its own request returns.
  const running =
    request && request.failed === undefined ? request.action : null;
  const pending = running !== null;
  const [claudeCode, setClaudeCode] = useState("");
  // The link or the code last copied: a new sign-in's differs, so its
  // button says Copy again.
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [test, setTest] = useState<SignInTest>({ state: "idle" });
  // A second click in the same tick still sees the old state: the ref
  // holds a running test back.
  const testing = useRef(false);
  // A sign-in over a connected account waits: the account still works, and
  // the card draws the sign-in.
  const connected =
    account?.accountStatus === "connected" &&
    account.loginStatus !== "waiting_external";
  const end = account?.signInEnd;
  // The member's own sign-in in progress; another member's shows as a queue.
  const login = account?.loginQueue ? undefined : account?.login;
  const authUrl = login?.phase === "waiting" ? login.authUrl : null;
  const deviceCode =
    login?.phase === "waiting" ? (login.userCode ?? null) : null;
  // Claude waits for the code from its page; once it has the code, the card
  // does not ask again.
  const askCode = provider === "claude" && login?.phase === "waiting";
  const failure = request?.failed;
  const signInFailure =
    failure && (request.action === "signIn" || request.action === "submit")
      ? failure
      : null;
  const actionFailure = failure && !signInFailure ? failure : null;
  // A sign-in that went through retires the failure of an earlier attempt,
  // or of a request that answered after the success: it must not come back
  // after a later sign-out. A Sign in again that could not start keeps its
  // reason on the account that still works.
  if (signInFailure && connected && account.loginStatus === "succeeded")
    setRequest(null);
  const title = provider === "codex" ? "Codex" : "Claude";
  const queueMessage = account?.loginQueue
    ? sharedLoginQueueMessage(i18n, title, account.loginQueue)
    : null;
  const scopeTitle =
    scope === "office"
      ? t("settings.signIn.scopeOffice")
      : t("settings.signIn.scopePersonal");
  const scopeHint =
    scope === "office"
      ? rich("settings.signIn.officeHint", {
          link: (chunk) => <strong>{chunk}</strong>,
        })
      : t("settings.signIn.personalHint");
  const routes = member?.base ?? "/api/me/provider-accounts";
  // A member's card has no push: it reads the member's sign-ins again.
  const reread = () => member?.reread() ?? Promise.resolve();

  // Ends this card's request, unless a newer one replaced it. Only the push
  // moves the accounts: an answer can be older than a push that overtook it.
  function settle(action: SignInRequest["action"], failed?: ReactNode) {
    setRequest((current) =>
      current?.action === action && current.failed === undefined
        ? failed === undefined
          ? null
          : { action, failed }
        : current,
    );
  }

  // Test: the account check Refresh runs, for this sign-in only, with its
  // result stated (the account the provider sees, or that it is signed out).
  // The route pushes the accounts it read.
  async function runTest() {
    if (testing.current) return;
    testing.current = true;
    setTest({ state: "running" });
    try {
      const result = await apiFetch<ProviderAccountsWire>(
        "POST",
        `${routes}/refresh`,
      );
      const tested = result.accounts?.find(
        (entry) => entry.provider === provider && entry.scope === scope,
      );
      await reread();
      setTest(
        tested?.accountStatus === "connected"
          ? {
              state: "works",
              account: tested.accountLabel?.trim() || null,
            }
          : { state: "signedOut" },
      );
    } catch {
      setTest({ state: "failed" });
    } finally {
      testing.current = false;
    }
  }

  async function connect(method: "browser" | "device") {
    const popup = window.open("about:blank", "_blank");
    setRequest({ action: "signIn" });
    try {
      const result = await apiFetch<ProviderLoginStartRes>(
        "POST",
        `${routes}/${provider}/login`,
        { method, scope },
      );
      if (result.authUrl) {
        if (popup) {
          popup.location.href = result.authUrl;
          popup.opener = null;
        } else window.open(result.authUrl, "_blank", "noopener,noreferrer");
      } else popup?.close();
      // The answer draws the sign-in at once; the next step needs the member
      // to act on its link or code, so no push can be newer.
      if (member) member.started(result.account);
      else
        dispatch({ type: "provider_login_started", account: result.account });
      settle("signIn");
    } catch (caught) {
      popup?.close();
      settle(
        "signIn",
        caught instanceof ApiError &&
          caught.code === "shared_login_in_progress" &&
          typeof caught.detail?.holderName === "string" &&
          typeof caught.detail.startedAt === "number"
          ? sharedLoginQueueMessage(i18n, title, {
              holderName: caught.detail.holderName,
              startedAt: caught.detail.startedAt,
            })
          : caught instanceof ApiError
            ? caught.message
            : t("settings.signIn.startFailed", { provider: title }),
      );
    }
  }

  async function submitClaudeCode() {
    setRequest({ action: "submit" });
    try {
      await apiFetch("POST", `${routes}/claude/callback`, {
        scope,
        code: claudeCode,
      });
      setClaudeCode("");
      await reread();
      settle("submit");
    } catch (caught) {
      settle(
        "submit",
        caught instanceof ApiError
          ? caught.message
          : t("settings.signIn.submitFailed"),
      );
    }
  }

  async function cancel() {
    setRequest({ action: "cancel" });
    try {
      await apiFetch("POST", `${routes}/${provider}/cancel`, { scope });
      await reread();
      settle("cancel");
    } catch (caught) {
      settle(
        "cancel",
        caught instanceof ApiError
          ? caught.message
          : t("settings.signIn.cancelFailed"),
      );
    }
  }

  async function disconnect() {
    setRequest({ action: "signOut" });
    try {
      await apiFetch("POST", `${routes}/${provider}/disconnect`, { scope });
      await reread();
      setConfirmingSignOut(false);
      settle("signOut");
    } catch (caught) {
      settle(
        "signOut",
        caught instanceof ApiError
          ? caught.message
          : t("settings.signIn.signOutFailed", { provider: title }),
      );
    }
  }

  // apiKeySource is set only when the agents sign in with a model key from
  // their env (Claude: a variable key behind a base URL). Only the personal
  // scope trades "not connected" for it: the office scope still says whether
  // the office has a sign-in.
  const apiKeySource = account?.apiKeySource;
  const apiKeyName = account?.apiKeyName ?? "ANTHROPIC_API_KEY";
  const statusState = !account
    ? loaded
      ? "unavailable"
      : "checking"
    : account.loginStatus === "waiting_external"
      ? "waiting"
      : account.cloud
        ? "cloud"
        : account.accountStatus === "not_connected" &&
            (account.apiKey || (scope === "personal" && apiKeySource))
          ? "apiKey"
          : account.accountStatus;
  const mark = (chunk: ReactNode) => (
    <strong
      data-sign-in-expired
      style={{ color: "var(--red-text)", fontWeight: 700 }}
    >
      {chunk}
    </strong>
  );
  const expiredStatus = account?.accountLabel
    ? rich("settings.signIn.expiredWas", {
        mark,
        account: <Data>{account.accountLabel}</Data>,
      })
    : mark(t("settings.signIn.expired"));
  const status =
    statusState === "checking"
      ? t("settings.signIn.checking")
      : statusState === "waiting"
        ? t("settings.signIn.waiting")
        : statusState === "connected"
          ? account?.accountLabel
            ? rich("settings.signIn.connectedAs", {
                account: <Data>{account.accountLabel}</Data>,
              })
            : t("settings.signIn.connected")
          : statusState === "unavailable"
            ? t("settings.signIn.unavailable")
            : statusState === "apiKey"
              ? t("settings.signIn.apiKey")
              : statusState === "cloud"
                ? t(
                    account?.cloud?.name === "vertex"
                      ? "settings.signIn.cloudVertex"
                      : "settings.signIn.cloudBedrock",
                  )
                : end?.state === "expired"
                  ? expiredStatus
                  : t("settings.signIn.notConnected");
  const statusTitle =
    statusState === "connected" && account?.accountLabel
      ? t("settings.signIn.connectedAs", { account: account.accountLabel })
      : status === expiredStatus
        ? account?.accountLabel
        : undefined;
  const signOutWarningId = useId();
  const signOutWarning = account?.externalCli
    ? t("settings.signIn.externalWarning", { provider: title })
    : account?.explicitDirectory
      ? t("settings.signIn.directoryWarning")
      : null;

  // `live` false: a held button, with nothing to act on. `locked`: the viewer
  // may not sign in here; the page draws it disabled, so it keeps its place.
  // `again`: on a connected account, beside Sign out.
  const signInButton = (live: boolean, locked = false, again = false) => (
    <button
      data-start-provider-login={live && !locked ? "" : undefined}
      style={{ ...dialogSaveBtn, ...(pageLook ? pageSignInStyle : keepWidth) }}
      title={pageLook && again ? t("settings.signIn.signInAgain") : undefined}
      onClick={
        live && !locked
          ? () => void connect(provider === "codex" ? "device" : "browser")
          : undefined
      }
      disabled={locked || pending}
    >
      {running === "signIn"
        ? t("settings.signIn.signingIn")
        : running === "signOut"
          ? t("settings.signIn.signingOut")
          : again
            ? t("settings.signIn.signInAgain")
            : t("settings.signIn.signIn")}
    </button>
  );
  const mayEnd = connected && end?.state === "may_end";
  const mayEndText = mayEnd
    ? t("settings.signIn.mayEnd", {
        date: formatDateTime(i18n.language, end.at, "monthDay"),
      })
    : null;
  // The account buttons this card draws once it knows the account,
  // remembered on this device so the next load holds the same ones; null while
  // a sign-in runs. A member's card, which their owner opens, holds Sign in
  // and remembers nothing. The page draws the row whether or not the viewer
  // may act (disabled when not), so the layout is the same for both.
  const canAct = !readOnly && environmentWrite;
  const checking = statusState === "checking";
  // An answer with no account for this provider leaves nothing to set up.
  const canSetUp = canAct && (checking || account !== undefined);
  const drawnRow = account ? drawnProviderRow(account) : null;
  const [heldRow] = useState<ProviderRow>(() =>
    member ? "signIn" : getProviderLayout()[scope][provider],
  );
  useEffect(() => {
    if (!pageLook || member || drawnRow === null) return;
    const layout = getProviderLayout();
    if (layout[scope][provider] === drawnRow) return;
    setProviderLayout({
      ...layout,
      [scope]: { ...layout[scope], [provider]: drawnRow },
    });
  }, [pageLook, member, drawnRow, scope, provider]);

  const signOutButton = (live: boolean) => (
    <button
      data-provider-sign-out={live && canAct ? "" : undefined}
      style={{
        ...filledSecondaryBtn,
        color: "var(--red-text)",
        ...keepWidth,
      }}
      onClick={live && canAct ? () => setConfirmingSignOut(true) : undefined}
      disabled={!canAct || pending}
    >
      {t("common.signOut")}
    </button>
  );
  const testButton = (live: boolean) => (
    <button
      style={{ ...filledSecondaryBtn, ...keepWidth }}
      disabled={!environmentWrite || (live && test.state === "running")}
      onClick={live && environmentWrite ? () => void runTest() : undefined}
      data-sign-in-test={live && environmentWrite ? "" : undefined}
    >
      {live && test.state === "running"
        ? t("settings.connections.test.running")
        : t("settings.connections.test.button")}
    </button>
  );
  const confirmButtons = (
    <>
      <button
        autoFocus
        style={{ ...filledSecondaryBtn, ...keepWidth }}
        onClick={() => setConfirmingSignOut(false)}
        disabled={pending}
      >
        {t("common.cancel")}
      </button>
      <button
        style={{
          ...filledSecondaryBtn,
          color: "var(--red-text)",
          ...(pageLook ? shrinks : null),
        }}
        title={pageLook ? signOutButtonLabel(i18n, pending) : undefined}
        onClick={() => void disconnect()}
        disabled={pending}
      >
        {signOutButtonLabel(i18n, pending)}
      </button>
    </>
  );
  // The chat card's confirm step of a sign-out. What the sign-out reaches
  // beyond the office is said here, where no other button stands beside it.
  const confirmSignOut = () => (
    <div
      role="dialog"
      aria-label={t("settings.signIn.signOutDialog", { provider: title })}
      aria-describedby={signOutWarning ? signOutWarningId : undefined}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
        flex: 1,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {confirmButtons}
      </div>
      {signOutWarning && (
        <p
          id={signOutWarningId}
          style={{
            ...hint,
            color: "var(--red-text)",
            margin: 0,
            flex: 1,
            minWidth: 180,
          }}
        >
          {signOutWarning}
        </p>
      )}
    </div>
  );

  const apiKey = useProviderApiKey({
    provider,
    scope,
    set: account?.apiKey === true,
    // A cloud owns the route: no API key to set beside it.
    held: account?.cloud !== undefined,
    canAct: canSetUp,
    routes,
    member,
  });
  const cloud = useClaudeCloudEntry({
    scope,
    cloud: account?.cloud,
    cloudVariable: account?.cloudVariable,
    canAct: canSetUp,
    routes,
    member,
  });

  // The source line speaks to the viewer ("your agents"); a member's card
  // says only that the key is used.
  const apiKeySourceText =
    !member && apiKeySource && API_KEY_SOURCE_LINE[apiKeySource]
      ? rich(API_KEY_SOURCE_LINE[apiKeySource], {
          name: apiKeyName,
          code: (chunk) => <Data>{chunk}</Data>,
        })
      : null;
  // The check itself failed: what the read answered, not an action's reason.
  // The page says it in the row's tip.
  const checkError =
    pageLook &&
    account?.accountStatus === "unavailable" &&
    account.loginStatus !== "failed"
      ? account.error
      : undefined;
  const notes = (
    <>
      {account?.error && checkError === undefined && (
        <p role="alert" style={{ color: "var(--red-text)", fontSize: 12 }}>
          {account.error}
        </p>
      )}
      {/* A refused code's reason can also arrive on the account. */}
      {signInFailure && signInFailure !== account?.error && (
        <p role="alert" style={{ color: "var(--red-text)", fontSize: 12 }}>
          {signInFailure}
        </p>
      )}
      {actionFailure && (
        <p role="alert" style={{ color: "var(--red-text)", fontSize: 12 }}>
          {actionFailure}
        </p>
      )}

      {queueMessage && (
        <div data-provider-login-queue style={{ margin: "12px 0" }}>
          <p style={{ ...hint, margin: "0 0 8px" }}>{queueMessage}</p>
          {canCancelSharedLogin && (
            <button
              data-cancel-shared-login
              style={{
                ...filledSecondaryBtn,
              }}
              onClick={() => void cancel()}
              disabled={pending}
            >
              {t("settings.signIn.cancelShared")}
            </button>
          )}
        </div>
      )}
    </>
  );
  const ownLogin = login && (
    <div data-own-login-controls style={{ margin: "12px 0" }}>
      {askCode && (
        <label style={{ display: "block", fontSize: 12, marginBottom: 8 }}>
          {t("settings.signIn.pasteCode")}
          <input
            value={claudeCode}
            onChange={(event) => setClaudeCode(event.target.value)}
            style={{ display: "block", width: "100%", marginTop: 4 }}
          />
        </label>
      )}
      {askCode && (
        <button
          style={{
            ...dialogSaveBtn,
            marginRight: 8,
          }}
          onClick={() => void submitClaudeCode()}
          disabled={pending || !claudeCode.trim()}
        >
          {t("settings.signIn.submitCode")}
        </button>
      )}
      <button
        style={filledSecondaryBtn}
        onClick={() => void cancel()}
        disabled={pending}
      >
        {t("settings.signIn.cancelSignIn")}
      </button>
    </div>
  );
  // The link and the code of a sign-in in progress.
  const loginSteps = (
    <>
      {authUrl && !connected && (
        <p style={{ ...hint, margin: "12px 0 0" }}>
          {t("settings.signIn.linkNotOpen")}{" "}
          <button
            style={{ ...filledSecondaryBtn, padding: "3px 10px" }}
            onClick={() =>
              void navigator.clipboard
                .writeText(authUrl)
                .then(() => setCopied(authUrl))
            }
          >
            {copied === authUrl
              ? t("settings.signIn.linkCopied")
              : t("settings.signIn.copyLink")}
          </button>
        </p>
      )}
      {deviceCode && !connected && (
        <div style={{ margin: "12px 0" }}>
          <p style={{ ...hint, margin: "0 0 6px" }}>
            {t("settings.signIn.enterCode")}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              style={{
                fontFamily: "'JetBrains Mono',monospace",
                fontSize: 16,
                fontWeight: 700,
                letterSpacing: 2,
                color: "var(--accent-text)",
                background: "var(--bg-code)",
                border: "1px solid var(--accent)",
                borderRadius: 8,
                padding: "6px 12px",
              }}
            >
              {deviceCode}
            </span>
            <button
              style={filledSecondaryBtn}
              onClick={() =>
                void navigator.clipboard
                  .writeText(deviceCode)
                  .then(() => setCopied(deviceCode))
              }
            >
              {copied === deviceCode ? t("common.copied") : t("common.copy")}
            </button>
          </div>
        </div>
      )}
    </>
  );

  if (pageLook) {
    // Every state draws one of these, so the account line is never empty.
    const row = checking
      ? heldRow
      : connected
        ? mayEnd
          ? "renew"
          : "signOut"
        : "signIn";
    const canSignIn =
      canAct &&
      (connected ||
        (account?.canBrowserLogin && !login && !account.loginQueue));
    const confirming = connected && canAct && confirmingSignOut;
    const live = !checking && !confirming;
    const accountActions = (
      <div
        data-provider-account-actions=""
        className="provider-row-account"
        {...(confirming
          ? {
              role: "dialog",
              "aria-label": t("settings.signIn.signOutDialog", {
                provider: title,
              }),
              "aria-describedby": signOutWarning ? signOutWarningId : undefined,
            }
          : null)}
      >
        {confirming ? (
          confirmButtons
        ) : row === "signOut" || row === "renew" ? (
          <>
            {row === "renew" &&
              signInButton(live, !checking && !canSignIn, true)}
            {signOutButton(live)}
            {testButton(live)}
          </>
        ) : (
          signInButton(live, !checking && !canSignIn)
        )}
      </div>
    );
    // A sign-out asks in the place of the account buttons. The set-up buttons
    // keep their space under it, and what the sign-out reaches is said there.
    const setUp = (
      <div style={actionsStyle}>
        <div
          data-provider-setup-actions=""
          inert={confirming}
          style={{
            ...actionRowStyle,
            visibility: confirming ? "hidden" : undefined,
          }}
        >
          {apiKey.button(live)}
          {provider === "claude" && cloud.buttons(live)}
        </div>
        {confirming && signOutWarning && (
          <p
            id={signOutWarningId}
            style={{
              ...hint,
              gridArea: "1 / 1",
              color: "var(--red-text)",
              margin: 0,
            }}
          >
            {signOutWarning}
          </p>
        )}
      </div>
    );
    // The status says each fact short, on one line that can be cut; the tip
    // beside it has the full sentences.
    const usesKey =
      !account?.cloud &&
      (account?.apiKey || (scope === "personal" && apiKeySource));
    const facts = (
      statusState === "cloud"
        ? [status, account?.cloud?.region]
        : statusState === "connected"
          ? [
              mayEndText && <span data-sign-in-may-end="">{mayEndText}</span>,
              usesKey && t("settings.signIn.apiKey"),
              status,
            ]
          : [status]
    ).filter(Boolean);
    const sentences = [
      // After another fact, the line can cut the account.
      statusState === "connected" && facts.length > 1 && status,
      mayEndText,
      apiKeySourceText,
      !account?.cloud && apiKey.state,
      cloud.state,
      provider === "claude" && cloud.variable,
      checkError,
    ].filter(Boolean);
    const held = (part: ReactNode) =>
      checking ? <Reserved dim>{part}</Reserved> : part;
    return (
      <div data-provider-row={provider} style={{ paddingBottom: 8 }}>
        <ProviderRowHead
          provider={provider}
          title={title}
          status={facts.map((fact, index) => (
            <Fragment key={index}>
              {index > 0 && " · "}
              {fact}
            </Fragment>
          ))}
          checking={checking}
          statusAttrs={{
            "data-provider-account-state": statusState,
            title: statusTitle,
          }}
          tip={
            sentences.length > 0 && (
              <span
                data-provider-status-detail=""
                style={{ display: "grid", gap: 6 }}
              >
                {sentences.map((sentence, index) => (
                  <span key={index}>{sentence}</span>
                ))}
              </span>
            )
          }
          account={held(accountActions)}
          data-sign-in-scope={scope}
        />
        {held(setUp)}
        <div data-provider-row-detail="">
          {/* A "Works" from before a sign-out no longer holds. */}
          {(connected || test.state !== "works") && (
            <SignInTestResult test={test} provider={provider} />
          )}
          {apiKey.detail}
          {provider === "claude" && cloud.detail}
        </div>
        {notes}
        {canAct && ownLogin}
        {loginSteps}
      </div>
    );
  }

  return (
    <div
      style={
        hideTopBorder
          ? {}
          : {
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: 14,
              marginTop: 14,
            }
      }
    >
      <div data-sign-in-scope={scope} style={scopeLineStyle}>
        {scopeTitle}
      </div>
      {!compact && <p style={{ ...hint, margin: "8px 0 0" }}>{scopeHint}</p>}
      <p
        data-provider-account-state={statusState}
        style={{ ...hint, margin: "8px 0 0" }}
      >
        <strong>{t("settings.signIn.status")}</strong> {status}
      </p>
      {mayEndText !== null && (
        <p data-sign-in-may-end style={{ ...hint, margin: "8px 0 0" }}>
          {mayEndText}
        </p>
      )}
      {apiKeySourceText && (
        <p
          {...{ [`data-${provider}-api-key-source`]: apiKeySource }}
          style={{ ...hint, margin: "8px 0 0" }}
        >
          {apiKeySourceText}
        </p>
      )}
      {notes}

      {!canAct
        ? readOnly &&
          !connected &&
          !account?.loginQueue &&
          account?.loginStatus !== "waiting_external" && (
            <p data-ask-office-owner style={{ ...hint, margin: "12px 0 0" }}>
              {t("settings.signIn.askOfficeOwner")}
            </p>
          )
        : login
          ? ownLogin
          : !account?.loginQueue &&
            account?.canBrowserLogin &&
            !connected && (
              <div style={signInRowStyle}>
                {signInButton(true)}
                <p style={{ ...hint, margin: 0, flex: 1, minWidth: 180 }}>
                  {t(
                    provider === "codex"
                      ? "settings.signIn.codexHint"
                      : "settings.signIn.claudeHint",
                  )}
                </p>
              </div>
            )}
      {loginSteps}
      {connected && (
        <div style={connectedRowStyle}>
          {canAct &&
            !confirmingSignOut &&
            mayEnd &&
            signInButton(true, false, true)}
          {canAct &&
            (confirmingSignOut ? confirmSignOut() : signOutButton(true))}
        </div>
      )}
      {account && (
        <>
          {/* A cloud owns the route: no API key to set beside it. */}
          {!account.cloud && apiKey.block}
          {provider === "claude" && cloud.block}
        </>
      )}
      {onStartNewConversation &&
        (account?.loginStatus === "succeeded" || connected) && (
          <div style={{ margin: "12px 0" }}>
            <p style={hint}>{t("settings.signIn.connectedStart")}</p>
            <button
              style={filledSecondaryBtn}
              onClick={() => void onStartNewConversation()}
            >
              {t("settings.signIn.startConversation")}
            </button>
          </div>
        )}
    </div>
  );
}

// The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c): the
// engine signs in with it. The typed key lives only in the field's own DOM node: it is never in
// React state, and closing the field (Save, Cancel, the card going) drops it.
// The page draws `button` in its row (disabled for a viewer who may not change
// the key) and `detail` under it, and says `state` in the row's tip; the chat
// card draws `block`, which gives such a viewer no button.
function useProviderApiKey({
  provider,
  scope,
  set,
  held,
  canAct,
  routes,
  member,
}: {
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  set: boolean;
  // Something else owns the route: the page's button stays, disabled.
  held: boolean;
  canAct: boolean;
  routes: string;
  member?: MemberSignIns;
}): {
  // `live` false: a held button, with nothing to act on.
  button: (live: boolean) => ReactNode;
  // The set key's sentence.
  state: ReactNode;
  // The open form, or why a remove failed.
  detail: ReactNode;
  block: ReactNode;
} {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const reread = () => member?.reread() ?? Promise.resolve();

  // The field unmounts, and the typed key goes with it.
  function close() {
    setOpen(false);
    setError(null);
  }

  async function save() {
    const key = field.current?.value ?? "";
    setBusy(true);
    setError(null);
    try {
      await apiFetch("POST", `${routes}/${provider}/api-key`, { scope, key });
      close();
      await reread();
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.code === "invalid_api_key"
          ? t("settings.signIn.apiKeyInvalid")
          : t("settings.signIn.apiKeySaveFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("POST", `${routes}/${provider}/api-key/remove`, {
        scope,
      });
      await reread();
    } catch {
      setError(t("settings.signIn.apiKeyRemoveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const errorLine = error && (
    <p
      role="alert"
      data-provider-api-key-error
      style={{ color: "var(--red-text)", fontSize: 12, margin: "8px 0 0" }}
    >
      {error}
    </p>
  );

  const showForm = open && canAct && !set && !held;
  const button = (live: boolean) => {
    const usable = live && canAct && !held;
    const use = t("settings.signIn.apiKeyUse");
    const removal = t("settings.signIn.apiKeyRemove");
    if (usable && set)
      return (
        <ConfirmRemoveButton
          data-provider-api-key-remove=""
          label={removal}
          others={[use]}
          onRemove={() => void remove()}
          disabled={busy}
        />
      );
    return (
      <button
        data-provider-api-key-open={usable && !showForm ? "" : undefined}
        style={{
          ...filledSecondaryBtn,
          ...(set ? { color: "var(--red-text)" } : null),
        }}
        onClick={usable ? () => setOpen(true) : undefined}
        disabled={!canAct || held || (set ? busy : showForm)}
      >
        <PairLabel
          now={set ? removal : use}
          others={[set ? use : removal, t("common.confirmQuestion")]}
        />
      </button>
    );
  };
  const state = !set
    ? null
    : scope === "office"
      ? t("settings.signIn.apiKeyOffice")
      : member
        ? t("settings.signIn.apiKeyMember", { member: member.username })
        : t("settings.signIn.apiKeyPersonal");
  const form = (
    <div style={{ margin: "12px 0" }}>
      <label style={{ display: "block", fontSize: 12, marginBottom: 8 }}>
        {t("settings.signIn.apiKeyLabel")}
        <input
          ref={field}
          data-provider-api-key-input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          autoFocus
          style={{ display: "block", width: "100%", marginTop: 4 }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !busy) void save();
          }}
        />
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          data-provider-api-key-save
          style={dialogSaveBtn}
          onClick={() => void save()}
          disabled={busy}
        >
          {t("common.save")}
        </button>
        <button
          data-provider-api-key-cancel
          style={filledSecondaryBtn}
          onClick={close}
          disabled={busy}
        >
          {t("common.cancel")}
        </button>
      </div>
      {errorLine}
    </div>
  );
  const detail = showForm ? form : set && !held ? errorLine : null;
  const block = set ? (
    <div style={{ margin: "12px 0" }}>
      <p data-provider-api-key-state style={{ ...hint, margin: 0 }}>
        {state}
      </p>
      {canAct && (
        <ConfirmRemoveButton
          data-provider-api-key-remove=""
          label={t("settings.signIn.apiKeyRemove")}
          onRemove={() => void remove()}
          disabled={busy}
          style={{ marginTop: 8 }}
        />
      )}
      {errorLine}
    </div>
  ) : !canAct ? null : showForm ? (
    form
  ) : (
    <div style={{ margin: "12px 0" }}>
      <button
        data-provider-api-key-open=""
        style={filledSecondaryBtn}
        onClick={() => setOpen(true)}
      >
        {t("settings.signIn.apiKeyUse")}
      </button>
    </div>
  );
  return { button, state, detail, block };
}

type SignInRequest = {
  action: "signIn" | "submit" | "cancel" | "signOut";
  // Its reason, once it failed.
  failed?: ReactNode;
};

type SignInTest =
  | { state: "idle" }
  | { state: "running" }
  | { state: "works"; account: string | null }
  | { state: "signedOut" }
  | { state: "failed" };

function SignInTestResult({
  test,
  provider,
}: {
  test: SignInTest;
  provider: ProviderAccountProvider;
}) {
  const { t } = useI18n();
  if (test.state === "idle" || test.state === "running") return null;
  const ok = test.state === "works";
  return (
    <div
      data-sign-in-test-result={test.state}
      style={{
        fontSize: 12,
        margin: "8px 0 0",
        color: ok ? "var(--green-text)" : "var(--red-text)",
        overflowWrap: "anywhere",
      }}
    >
      {test.state === "works" ? (
        <>
          {t("settings.connections.test.works")}
          {test.account && (
            <>
              {" · "}
              <Data>{test.account}</Data>
            </>
          )}
          {/* What Works means: the check the test ran (Nil, 2026-10-14). */}
          <HelpTip
            text={t(
              provider === "claude"
                ? "settings.connections.test.help.claude"
                : "settings.connections.test.help.codex",
            )}
          />
        </>
      ) : test.state === "signedOut" ? (
        t("integrations.providers.testSignedOut")
      ) : (
        t("settings.connections.test.requestFailed")
      )}
    </div>
  );
}
