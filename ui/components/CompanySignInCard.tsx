// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): the
// provider's values, a test with the owner's own account, and the switch.
// One button saves the values as a draft and tests them; the test leaves the
// office for the provider and comes back here (settingsDoorForSearch in
// ui/routes.ts). OfficeSignInPane draws it only when the feature is not hidden.
// Server side: the companySignIn.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import type {
  CompanyDamageWire,
  CompanyProviderWire,
  CompanySignInBlockerWire,
  CompanySignInDropDraftReq,
  CompanySignInEnabledReq,
  CompanySignInReq,
  CompanySignInStartRes,
  CompanySignInTestWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import {
  cardStyle,
  codeStyle,
  hint,
  subLabel,
  subsectionHeader,
} from "./access-shared.tsx";
import { CompanyDamaged } from "./CompanyDamaged.tsx";
import { CompanyPausedList } from "./CompanyPausedList.tsx";
import {
  CompanyFailingNote,
  CompanyNewClientNote,
  CompanyOffQuestion,
  CompanyOnHoldNote,
  ProviderDetail,
  REASON_KEYS,
} from "./CompanySignInStatus.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Data } from "./Data.tsx";
import {
  cardActionBtn,
  dialogInput,
  filledSecondaryBtn,
} from "./dialog-styles.ts";
import { MaskedInput } from "./MaskedInput.tsx";
import { SavedMarkRow, useSavedMark } from "./SavedMark.tsx";
import {
  UnsavedChangesPrompt,
  useUnsavedChangesPrompt,
} from "./UnsavedChangesPrompt.tsx";
import { noTranslate } from "../no-translate.ts";

const BLOCKER_KEYS = {
  public_url_needed: "settings.emailSignIn.needsPublicUrl",
  provider_needed: "settings.companySignIn.needsProvider",
  test_needed: "settings.companySignIn.needsTest",
} as const satisfies Record<CompanySignInBlockerWire, string>;

type Kind = "okta" | "entra" | "google" | "other";
interface Form {
  kind: Kind;
  // The issuer address; for Entra the tenant ID.
  address: string;
  clientId: string;
  domain: string;
}

const EMPTY: Form = { kind: "okta", address: "", clientId: "", domain: "" };
const ENTRA_ISSUER =
  /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0\/?$/i;
const OKTA_ISSUER = /^https:\/\/[^/]+\.(okta|oktapreview|okta-emea)\.com\/?$/i;

function formOf(provider: CompanyProviderWire | null): Form {
  if (!provider) return EMPTY;
  const { issuer, clientId } = provider;
  const rest = { clientId, domain: provider.domain ?? "" };
  if (issuer === GOOGLE_ISSUER) return { ...rest, kind: "google", address: "" };
  const tenant = ENTRA_ISSUER.exec(issuer)?.[1];
  if (tenant) return { ...rest, kind: "entra", address: tenant };
  return {
    ...rest,
    kind: OKTA_ISSUER.test(issuer) ? "okta" : "other",
    address: issuer,
  };
}

function issuerOf({ kind, address }: Form): string {
  const typed = address.trim();
  if (kind === "google") return GOOGLE_ISSUER;
  if (kind === "entra")
    return `https://login.microsoftonline.com/${encodeURIComponent(typed)}/v2.0`;
  return !typed || /^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`;
}

function isWire(v: unknown): v is CompanySignInWire {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return typeof s.enabled === "boolean" && Array.isArray(s.blockers);
}

// Null for an error of another kind.
function damageOf(e: unknown): CompanyDamageWire | null {
  if (!(e instanceof ApiError) || e.code !== "records_unreadable") return null;
  const lost = e.detail?.damaged as Partial<CompanyDamageWire> | undefined;
  return lost
    ? { records: lost.records === true, settings: lost.settings === true }
    : null;
}

const messageOf = (e: unknown, otherwise: string) =>
  e instanceof ApiError ? e.message : otherwise;

export function CompanySignInCard({
  fromTest = false,
  closeRef,
}: {
  // The browser came back from a test: its result scrolls into view.
  fromTest?: boolean;
  closeRef?: React.MutableRefObject<((after?: () => void) => void) | null>;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<CompanySignInWire | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [damage, setDamage] = useState<CompanyDamageWire | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [askOff, setAskOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mark = useSavedMark();
  const mounted = useRef(true);

  const saved = formOf(state?.draft ?? state?.provider ?? null);
  const dirty =
    !!state &&
    (!!secret ||
      (Object.keys(form) as (keyof Form)[]).some((k) => form[k] !== saved[k]));
  const prompt = useUnsavedChangesPrompt(dirty, {
    closeRef,
    onDiscard: () => {
      setForm(saved);
      setSecret("");
    },
  });

  function adopt(next: CompanySignInWire) {
    setState(next);
    setForm(formOf(next.draft ?? next.provider));
    setSecret("");
    setError(null);
  }

  function load() {
    apiFetch<unknown>("GET", "/api/company-sign-in")
      .then((next) => {
        if (!mounted.current) return;
        setDamage(null);
        if (isWire(next)) adopt(next);
        else setFailed(t("settings.companySignIn.loadFailed"));
      })
      .catch((e) => {
        if (!mounted.current) return;
        const lost = damageOf(e);
        setDamage(lost);
        if (!lost) setFailed(t("settings.companySignIn.loadFailed"));
      });
  }

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
    // Once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const issuer = issuerOf(form);
  const clientId = form.clientId.trim();
  // The office keeps a secret for its issuer and client only.
  const secretKept = [state?.draft, state?.provider].some(
    (p) => p?.secretSet && p.issuer === issuer && p.clientId === clientId,
  );
  // Not on this page yet: a save keeps the claim that the issuer has.
  const groupsClaim = [state?.draft, state?.provider].find(
    (p) => p?.issuer === issuer,
  )?.groupsClaim;
  const complete =
    !!issuer &&
    (form.kind !== "entra" || !!form.address.trim()) &&
    !!clientId &&
    (!!secret.trim() || secretKept) &&
    (form.kind !== "google" || !!form.domain.trim());

  async function test() {
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        const next = await apiFetch<CompanySignInWire>(
          "PUT",
          "/api/company-sign-in",
          {
            issuer,
            clientId,
            ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
            domain: form.kind === "google" ? form.domain.trim() : null,
            ...(groupsClaim ? { groupsClaim } : {}),
          } satisfies CompanySignInReq,
        );
        if (!mounted.current) return;
        adopt(next);
      }
      const { url } = await apiFetch<CompanySignInStartRes>(
        "POST",
        "/api/company-sign-in/test",
      );
      if (mounted.current) window.location.assign(url);
    } catch (e) {
      if (!mounted.current) return;
      const code = e instanceof ApiError ? e.code : null;
      setError(
        code === "unreachable" || code === "bad_issuer"
          ? t(REASON_KEYS[code])
          : messageOf(e, t("common.saveFailed")),
      );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const setEnabled = (enabled: boolean) => {
    setAskOff(false);
    return put(
      "/enabled",
      { enabled } satisfies CompanySignInEnabledReq,
      setState,
    );
  };
  // Typed values that are not saved go too: the form shows the live ones.
  const dropNew = () =>
    put("", { draft: null } satisfies CompanySignInDropDraftReq, adopt);

  async function put(
    path: "" | "/enabled",
    body: unknown,
    take: (next: CompanySignInWire) => void,
  ) {
    setBusy(true);
    mark.clear();
    try {
      const next = await apiFetch<CompanySignInWire>(
        "PUT",
        `/api/company-sign-in${path}`,
        body,
      );
      if (!mounted.current) return;
      take(next);
      mark.saved();
    } catch (e) {
      if (mounted.current) mark.failed(messageOf(e, t("common.saveFailed")));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const blocker = dirty ? "test_needed" : state?.blockers[0];
  // Off with something missing: it cannot turn on. Turning off always works.
  const blocked = !state || (!state.enabled && !!blocker);
  // Values that wait while the switch is on: the live ones go on.
  const waiting = !!state?.enabled && !!state.draft;
  const line = waiting
    ? t("settings.companySignIn.newWaits")
    : state?.enabled && !state.live
      ? t("settings.companySignIn.notLive")
      : state && !state.enabled && blocker
        ? t(BLOCKER_KEYS[blocker])
        : "\u00a0";

  const text = (
    label: string,
    key: "address" | "clientId" | "domain",
    placeholder?: string,
  ) => (
    <label style={subLabel}>
      {label}
      <input
        value={form[key]}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        disabled={busy}
        data-company-field={key}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        style={{ ...dialogInput, marginTop: 5 }}
      />
    </label>
  );

  return (
    <div
      style={{ ...cardStyle, marginTop: 12 }}
      aria-busy={!state && !failed && !damage}
      data-company-sign-in=""
    >
      <h5 style={{ ...subsectionHeader, margin: "0 0 6px" }}>
        {t("settings.companySignIn.title")}
      </h5>
      <p style={hint}>{t("settings.companySignIn.hint")}</p>
      {failed ? (
        <p style={{ ...hint, color: "var(--red-text)" }}>{failed}</p>
      ) : damage ? (
        <CompanyDamaged
          damage={damage}
          onStarted={(next) => {
            if (!mounted.current) return;
            setDamage(null);
            adopt(next);
          }}
          onChanged={load}
        />
      ) : (
        <fieldset
          disabled={!state}
          style={{
            border: 0,
            padding: 0,
            margin: 0,
            minWidth: 0,
            opacity: state ? 1 : 0.5,
          }}
        >
          <label style={subLabel}>
            {t("settings.mail.provider")}
            <select
              value={form.kind}
              disabled={busy}
              data-company-field="kind"
              onChange={(e) =>
                setForm({
                  ...form,
                  kind: e.target.value as Kind,
                  address: "",
                })
              }
              style={{ ...dialogInput, marginTop: 5 }}
            >
              <option value="okta">Okta</option>
              <option value="entra">Microsoft Entra</option>
              <option value="google">Google Workspace</option>
              <option value="other">{t("settings.mail.providerOther")}</option>
            </select>
          </label>
          <div style={{ marginTop: 8 }}>
            <div style={subLabel}>
              {t("settings.companySignIn.redirectAddress")}
            </div>
            {state && !state.redirectUri ? (
              <p style={{ ...hint, margin: 0 }}>
                {t("settings.companySignIn.redirectNeedsUrl")}
              </p>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <code
                    {...noTranslate()}
                    style={codeStyle}
                    data-company-redirect=""
                  >
                    {state?.redirectUri ?? "\u00a0"}
                  </code>
                  <CopyButton getText={() => state?.redirectUri ?? ""} />
                </div>
                <p style={{ ...hint, margin: "4px 0 0" }}>
                  {t("settings.companySignIn.redirectHint")}
                </p>
              </>
            )}
          </div>
          {form.kind === "entra"
            ? text(t("settings.companySignIn.tenantId"), "address")
            : form.kind !== "google" &&
              text(
                t(
                  form.kind === "okta"
                    ? "settings.companySignIn.oktaAddress"
                    : "settings.companySignIn.issuerAddress",
                ),
                "address",
                form.kind === "okta"
                  ? "https://example.okta.com"
                  : "https://login.example.com",
              )}
          {form.kind === "google" &&
            text(
              t("settings.companySignIn.googleDomain"),
              "domain",
              "example.com",
            )}
          {text(t("settings.companySignIn.clientId"), "clientId")}
          <label style={subLabel}>
            {t("settings.companySignIn.clientSecret")}
            <MaskedInput
              value={secret}
              disabled={busy}
              data-company-field="clientSecret"
              placeholder={
                secretKept ? t("settings.mail.passwordKeep") : undefined
              }
              onChange={(e) => setSecret(e.target.value)}
              style={{ ...dialogInput, marginTop: 5 }}
            />
          </label>
          <button
            type="button"
            data-company-test=""
            disabled={busy || !complete || !state?.redirectUri}
            onClick={() => void test()}
            style={{ ...cardActionBtn, marginTop: 12 }}
          >
            {t(
              dirty
                ? "settings.companySignIn.saveAndTest"
                : "settings.companySignIn.test",
            )}
          </button>
          <p style={{ ...hint, margin: "6px 0 0" }}>
            {t("settings.companySignIn.testHint")}
          </p>
          {error && (
            <p
              role="status"
              style={{ ...hint, margin: "6px 0 0", color: "var(--red-text)" }}
            >
              {error}
            </p>
          )}
          {state?.test && (
            <TestResult
              key={state.test.at}
              result={state.test}
              show={fromTest}
              outdated={dirty}
            />
          )}
          {prompt.open && (
            <UnsavedChangesPrompt
              onDiscard={prompt.discard}
              onCancel={prompt.cancel}
            />
          )}
          <SavedMarkRow state={mark.state} style={{ marginTop: 14 }}>
            <label style={{ display: "flex", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                // Unknown until the setting arrives: never a real "off".
                ref={(box) => {
                  if (box) box.indeterminate = !state;
                }}
                data-company-enable=""
                disabled={busy || blocked}
                checked={!!state?.enabled}
                onChange={(e) => {
                  if (e.target.checked) void setEnabled(true);
                  else setAskOff(true);
                }}
              />
              <span style={{ opacity: blocked ? 0.5 : 1 }}>
                {t("settings.companySignIn.enable")}
              </span>
            </label>
          </SavedMarkRow>
          {askOff && state?.enabled && (
            <CompanyOffQuestion
              onHold={state.onHold}
              busy={busy}
              onConfirm={() => void setEnabled(false)}
              onCancel={() => setAskOff(false)}
            />
          )}
          <p style={hint} data-company-line="">
            {line}
          </p>
          {state && !state.enabled && (
            <CompanyOnHoldNote onHold={state.onHold} />
          )}
          {state && <CompanyNewClientNote state={state} />}
          {state?.failing && <CompanyFailingNote failing={state.failing} />}
          {state && <CompanyPausedList isMobile={false} titled after={state} />}
          {waiting && (
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                marginTop: 8,
              }}
            >
              <button
                type="button"
                data-company-use-new=""
                disabled={busy || !!blocker}
                onClick={() => void setEnabled(true)}
                style={cardActionBtn}
              >
                {t("settings.companySignIn.useNew")}
              </button>
              <button
                type="button"
                data-company-drop-new=""
                disabled={busy}
                onClick={() => void dropNew()}
                style={filledSecondaryBtn}
              >
                {t("settings.companySignIn.dropNew")}
              </button>
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
}

// What the last test in this browser session found.
function TestResult({
  result,
  show,
  outdated,
}: {
  result: CompanySignInTestWire;
  show: boolean;
  // The form holds other values than the saved ones.
  outdated: boolean;
}) {
  const { t, rich } = useI18n();
  const box = useRef<HTMLDivElement | null>(null);
  const [offer, setOffer] = useState(result.ok ? result.offer : null);
  const [connected, setConnected] = useState(result.ok && result.connected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const username = useAppState().sessionContext?.username;

  useEffect(() => {
    if (show) box.current?.scrollIntoView({ block: "center" });
  }, [show]);

  async function connect() {
    if (!username) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `/api/users/${encodeURIComponent(username)}/company-account/confirm`,
        { offer },
      );
      setConnected(true);
      setOffer(null);
    } catch (e) {
      setError(messageOf(e, t("common.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  const lineStyle = { ...hint, margin: "4px 0 0" };
  return (
    <div
      ref={box}
      role="status"
      data-company-test-result={result.ok ? "ok" : result.reason}
      style={{
        ...cardStyle,
        marginTop: 10,
        background: "var(--bg-base)",
      }}
    >
      <p
        style={{
          ...hint,
          margin: 0,
          fontWeight: 600,
          color: result.ok ? "var(--green-text)" : "var(--red-text)",
        }}
      >
        {t(
          result.ok
            ? "settings.companySignIn.passed"
            : "settings.companySignIn.testFailed",
        )}
      </p>
      {result.ok ? (
        <>
          <p style={lineStyle}>
            {rich("settings.companySignIn.signedInAs", {
              account: (
                <Data>
                  {[result.name, result.email].filter(Boolean).join(" · ") ||
                    t("settings.companyAccount.noAddress")}
                </Data>
              ),
            })}
          </p>
          {!result.emailVerified && (
            <p style={lineStyle}>{t("settings.companySignIn.notVerified")}</p>
          )}
          {connected ? (
            <p style={lineStyle} data-company-test-connected="">
              {t("settings.companySignIn.connectedToYou")}
            </p>
          ) : (
            offer && (
              <>
                <button
                  type="button"
                  data-company-test-connect=""
                  disabled={busy}
                  onClick={() => void connect()}
                  style={{ ...cardActionBtn, marginTop: 8 }}
                >
                  {t("settings.companySignIn.connectToMe")}
                </button>
                <p style={lineStyle}>
                  {t("settings.companyAccount.onlyWayIn")}
                </p>
              </>
            )
          )}
        </>
      ) : (
        <>
          <p style={lineStyle}>{t(REASON_KEYS[result.reason])}</p>
          <ProviderDetail detail={result.detail} />
        </>
      )}
      {outdated && (
        <p style={lineStyle}>{t("settings.companySignIn.valuesChanged")}</p>
      )}
      {error && (
        <p style={{ ...lineStyle, color: "var(--red-text)" }}>{error}</p>
      )}
    </div>
  );
}
