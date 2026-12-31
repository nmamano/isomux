// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): the
// provider's values, a test with the owner's own account, and the switch.
// One button saves the values as a draft and tests them; the test leaves the
// office for the provider and comes back here (settingsDoorForSearch in
// ui/routes.ts). Until values are saved the card is closed: one line and the
// button [data-company-set-up], which opens the form for this visit.
// OfficeSignInPane draws it only when the feature is not hidden.
// Server side: the companySignIn.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import type {
  CompanyAccessChangeWire,
  CompanyAccessWire,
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
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  companyProviderKind,
  entraTenantOf,
  type CompanyProviderKind,
} from "../company-provider.ts";
import {
  companySignInLayoutOf,
  companySignInSetUp,
  getCompanySignInLayout,
  setCompanySignInLayout,
} from "../device-settings.ts";
import {
  cardStyle,
  codeStyle,
  hint,
  subLabel,
  subsectionHeader,
} from "./access-shared.tsx";
import { CompanyAccessSection } from "./CompanyAccessSection.tsx";
import {
  changesOf,
  CompanyChangesQuestion,
} from "./CompanyChangesQuestion.tsx";
import { CompanyDamaged } from "./CompanyDamaged.tsx";
import { CompanyOnlySection } from "./CompanyOnlySection.tsx";
import { CompanyPausedList } from "./CompanyPausedList.tsx";
import { CompanyWaitingList } from "./CompanyWaitingList.tsx";
import {
  CompanyFailingNote,
  CompanyKeptOwnerNote,
  CompanyNewClientNote,
  CompanySecretNote,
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

const GUIDE = "https://isomux.com/docs/company-sign-in";

const BLOCKER_KEYS = {
  public_url_needed: "settings.emailSignIn.needsPublicUrl",
  provider_needed: "settings.companySignIn.needsProvider",
  test_needed: "settings.companySignIn.needsTest",
  groups_needed: "settings.companySignIn.needsGroups",
} as const satisfies Record<CompanySignInBlockerWire, string>;

interface Form {
  kind: CompanyProviderKind;
  // The issuer address; for Entra the tenant ID.
  address: string;
  clientId: string;
  domain: string;
  // Null: the owner did not change the one that the issuer has.
  groupsClaim: string | null;
  // The day on which the client secret ends. Null: the owner did not change it.
  secretEndsOn: string | null;
}

const EMPTY: Form = {
  kind: "okta",
  address: "",
  clientId: "",
  domain: "",
  groupsClaim: null,
  secretEndsOn: null,
};
const DEFAULT_GROUPS_CLAIM = "groups";

function formOf(provider: CompanyProviderWire | null): Form {
  if (!provider) return EMPTY;
  const { issuer, clientId } = provider;
  const kind = companyProviderKind(issuer);
  return {
    kind,
    address: kind === "google" ? "" : (entraTenantOf(issuer) ?? issuer),
    clientId,
    domain: provider.domain ?? "",
    groupsClaim: null,
    secretEndsOn: null,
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
  const { t, rich } = useI18n();
  // The parts that the card showed last time, drawn until the settings arrive.
  const { sessionContext } = useAppState();
  const [held] = useState(() =>
    getCompanySignInLayout(sessionContext?.companySignIn === true),
  );
  const [people, setPeople] = useState(held.people);
  const [paused, setPaused] = useState(held.paused);
  const [state, setState] = useState<CompanySignInWire | null>(null);
  useEffect(() => {
    if (state)
      setCompanySignInLayout(companySignInLayoutOf(state, { people, paused }));
  }, [state, people, paused]);
  const [opened, setOpened] = useState(false);
  const closed =
    !opened && !(state ? companySignInSetUp(state) : held.setUp || fromTest);
  const [failed, setFailed] = useState<string | null>(null);
  const [damage, setDamage] = useState<CompanyDamageWire | null>(null);
  const [form, setForm] = useState<Form>({ ...EMPTY, kind: held.kind });
  const [secret, setSecret] = useState("");
  const [moreOpen, setMoreOpen] = useState(held.more);
  const [busy, setBusy] = useState(false);
  const [askOff, setAskOff] = useState(false);
  // What the switch does to the members, until the owner clicks.
  const [changes, setChanges] = useState<CompanyAccessChangeWire | null>(null);
  // The section "Who can sign in" holds values that are not saved.
  const [accessDirty, setAccessDirty] = useState(false);
  const [addGroup, setAddGroup] = useState<{ group: string } | null>(null);
  // Another key: the section starts again from the saved values.
  const [accessKey, setAccessKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const mark = useSavedMark();
  const mounted = useRef(true);

  // What the switch would make live: the test and the groups are about it.
  const next = state?.draft ?? state?.provider ?? null;
  const saved = formOf(next);
  const dirty =
    !!state &&
    (!!secret ||
      (Object.keys(form) as (keyof Form)[]).some((k) => form[k] !== saved[k]));
  const prompt = useUnsavedChangesPrompt(dirty || accessDirty, {
    closeRef,
    onDiscard: () => {
      setAddGroup(null);
      setAccessKey(accessKey + 1);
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

  // The answer of a save elsewhere on this card. It can hold another owner's
  // draft: the form shows it, unless this owner typed something.
  const typed = useRef(false);
  useEffect(() => {
    typed.current = dirty;
  });
  function takeOver(next: CompanySignInWire) {
    if (typed.current) setState(next);
    else adopt(next);
  }

  function load() {
    apiFetch<unknown>("GET", "/api/company-sign-in")
      .then((next) => {
        if (!mounted.current) return;
        setDamage(null);
        if (!isWire(next)) {
          setFailed(t("settings.companySignIn.loadFailed"));
          return;
        }
        adopt(next);
        // So the owner who enters a new secret sees that it has a day too.
        // One that the owner opened or closed meanwhile stays as it is.
        const day = !!(next.draft ?? next.provider)?.secretEndsOn;
        setMoreOpen((open) => (open === held.more ? day : open));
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
  const keptBy = [state?.draft, state?.provider].find(
    (p) => p?.secretSet && p.issuer === issuer && p.clientId === clientId,
  );
  const secretKept = !!keptBy;
  // A new secret has no day until the owner enters one.
  const secretEndsOn =
    form.secretEndsOn ?? (secret.trim() ? "" : (keptBy?.secretEndsOn ?? ""));
  // A save keeps the claim that the issuer has.
  const savedClaim = [state?.draft, state?.provider].find(
    (p) => p?.issuer === issuer,
  )?.groupsClaim;
  const groupsClaim = form.groupsClaim?.trim() || savedClaim;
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
            ...(form.secretEndsOn === null
              ? {}
              : { secretEndsOn: form.secretEndsOn || null }),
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

  const setEnabled = (enabled: boolean, confirm?: CompanyAccessChangeWire) => {
    setAskOff(false);
    setChanges(null);
    return put(
      "/enabled",
      {
        enabled,
        ...(confirm ? { confirm } : {}),
      } satisfies CompanySignInEnabledReq,
      takeOver,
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
      if (!mounted.current) return;
      const asked = changesOf(e);
      if (asked) setChanges(asked);
      else mark.failed(messageOf(e, t("common.saveFailed")));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const blocker = dirty
    ? "test_needed"
    : accessDirty
      ? "groups_needed"
      : state?.blockers[0];
  // The question is about the saved values, and the switch now waits.
  if (changes && blocker) setChanges(null);
  // Off with something missing: it cannot turn on. Turning off always works.
  const blocked = !state || (!state.enabled && !!blocker);
  // Values that wait while the switch is on: the live ones go on.
  const waiting = state ? state.enabled && !!state.draft : held.waiting;
  const line = !state
    ? "\u00a0"
    : waiting
      ? t(
          blocker === "groups_needed"
            ? "settings.companySignIn.newNeedsGroups"
            : "settings.companySignIn.newWaits",
        )
      : state?.enabled && !state.live
        ? t("settings.companySignIn.notLive")
        : state && !state.enabled && blocker
          ? t(BLOCKER_KEYS[blocker])
          : "\u00a0";

  const text = (
    label: string,
    key: "address" | "clientId" | "domain" | "groupsClaim",
    placeholder?: string,
    value = form[key] ?? "",
  ) => (
    <label style={subLabel}>
      {label}
      <input
        value={value}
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
      <p style={hint}>
        {closed
          ? t("settings.companySignIn.setUpHint")
          : rich("settings.companySignIn.hint", {
              link: (chunk) => (
                <a
                  href={GUIDE}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--accent-text)" }}
                >
                  {chunk}
                </a>
              ),
            })}
      </p>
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
      ) : closed ? (
        <button
          type="button"
          data-company-set-up=""
          disabled={!state}
          onClick={() => setOpened(true)}
          style={{
            ...cardActionBtn,
            marginTop: 10,
            opacity: state ? 1 : 0.5,
          }}
        >
          {t("settings.companySignIn.setUp")}
        </button>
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
              // Set up, which had the focus, is gone.
              autoFocus={opened}
              onChange={(e) =>
                setForm({
                  ...form,
                  kind: e.target.value as CompanyProviderKind,
                  address: "",
                  groupsClaim: null,
                  secretEndsOn: null,
                })
              }
              style={{ ...dialogInput, marginTop: 5 }}
            >
              <option value="okta">Okta</option>
              <option value="entra">Microsoft Entra</option>
              <option value="other">{t("settings.mail.providerOther")}</option>
            </select>
          </label>
          <div style={{ marginTop: 8 }}>
            <div style={subLabel}>
              {t("settings.companySignIn.redirectAddress")}
            </div>
            {(state ? !state.redirectUri : !held.address) ? (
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
                    {state?.redirectUri ?? (
                      <span style={{ visibility: "hidden" }}>
                        {"x".repeat(held.address)}
                      </span>
                    )}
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
                secretKept ? t("settings.companySignIn.secretKeep") : undefined
              }
              onChange={(e) => setSecret(e.target.value)}
              style={{ ...dialogInput, marginTop: 5 }}
            />
          </label>
          {form.kind !== "google" && (
            <details
              open={moreOpen}
              onToggle={(e) => setMoreOpen(e.currentTarget.open)}
              style={{ marginTop: 10 }}
            >
              <summary style={{ ...hint, cursor: "pointer" }}>
                {t("settings.companySignIn.more")}
              </summary>
              {text(
                t("settings.companySignIn.groupsClaim"),
                "groupsClaim",
                DEFAULT_GROUPS_CLAIM,
                form.groupsClaim ?? savedClaim ?? DEFAULT_GROUPS_CLAIM,
              )}
              <p style={{ ...hint, margin: "4px 0 0" }}>
                {t("settings.companySignIn.groupsClaimHint")}
              </p>
              <label style={subLabel}>
                {t("settings.companySignIn.secretEndsOn")}
                <input
                  type="date"
                  value={secretEndsOn}
                  min="2000-01-01"
                  max="2100-12-31"
                  disabled={busy}
                  data-company-field="secretEndsOn"
                  onChange={(e) =>
                    setForm({ ...form, secretEndsOn: e.target.value })
                  }
                  style={{ ...dialogInput, marginTop: 5 }}
                />
              </label>
              <p style={{ ...hint, margin: "4px 0 0" }}>
                {t("settings.companySignIn.secretEndsHint")}
              </p>
            </details>
          )}
          <button
            type="button"
            data-company-test=""
            // The test leaves the page, and unsaved values would go.
            disabled={busy || !complete || !state?.redirectUri || accessDirty}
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
            {t(
              accessDirty
                ? "settings.companySignIn.needsAccessFirst"
                : "settings.companySignIn.testHint",
            )}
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
              access={state.access}
              groupsClaim={
                next && next.issuer !== GOOGLE_ISSUER ? next.groupsClaim : null
              }
              onAddGroup={(group) => setAddGroup({ group })}
            />
          )}
          <CompanyAccessSection
            key={accessKey}
            access={state?.access ?? null}
            held={held}
            issuer={next?.issuer ?? null}
            draftWaits={waiting}
            enterpriseHint={state?.enterpriseHint ?? false}
            addGroup={addGroup}
            onSaved={takeOver}
            onDirty={setAccessDirty}
          />
          {state?.keptOwner && (
            <CompanyKeptOwnerNote member={state.keptOwner} />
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
              onlyCompany={state.onlyCompany}
              busy={busy}
              onConfirm={() => void setEnabled(false)}
              onCancel={() => setAskOff(false)}
            />
          )}
          {changes && (
            <CompanyChangesQuestion
              changes={changes}
              busy={busy}
              onConfirm={() => void setEnabled(true, changes)}
              onCancel={() => setChanges(null)}
            />
          )}
          <p style={hint} data-company-line="">
            {line}
          </p>
          {state && !state.enabled && (
            <CompanyOnHoldNote onHold={state.onHold} />
          )}
          {state && <CompanyNewClientNote state={state} />}
          {state && <CompanySecretNote state={state} />}
          {state?.failing && <CompanyFailingNote failing={state.failing} />}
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
          {(state ? state.enabled : held.enabled) && (
            <CompanyOnlySection state={state} held={held} onSaved={takeOver} />
          )}
          {/* It loads after the settings, so it moves no control. */}
          <CompanyWaitingList
            isMobile={false}
            titled
            wait={!state}
            after={state}
            held={heldLines(held.people)}
            onCount={setPeople}
          />
        </fieldset>
      )}
      {/* Also in the closed card: refused members stay paused when the values are
          lost. One place for both, so a click on Set up does not load it again. */}
      {!failed && !damage && (
        <CompanyPausedList
          isMobile={false}
          titled
          wait={!state}
          after={state}
          held={heldLines(held.paused)}
          onCount={setPaused}
        />
      )}
    </div>
  );
}

// This device keeps how many lines there were: most have the button.
const heldLines = (count: number) => Array.from({ length: count }, () => true);

// What the last test in this browser session found.
function TestResult({
  result,
  show,
  outdated,
  access,
  groupsClaim,
  onAddGroup,
}: {
  result: CompanySignInTestWire;
  show: boolean;
  // The form holds other values than the saved ones.
  outdated: boolean;
  access: CompanyAccessWire;
  // Null: this provider sends no groups.
  groupsClaim: string | null;
  onAddGroup: (group: string) => void;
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
          {groupsClaim !== null && (
            <TestGroups
              groups={result.groups}
              claim={groupsClaim}
              onAdd={onAddGroup}
            />
          )}
          {result.entry && (
            <p style={lineStyle} data-company-test-entry={result.entry}>
              {t(entryKey(result.entry, access))}
            </p>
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

type Entry = Extract<CompanySignInTestWire, { ok: true }>["entry"];
function entryKey(
  entry: NonNullable<Entry>,
  access: CompanyAccessWire,
): PlainMessageKey {
  if (entry === "not_in_group") return "settings.companySignIn.entry.no";
  if (entry === "too_many_groups")
    return "settings.companySignIn.entry.tooMany";
  // Without an owners group the sign-in changes no role.
  return access.ownersGroup === null
    ? "settings.companySignIn.entry.in"
    : `settings.companySignIn.entry.${entry}`;
}

// The groups that the provider named: a click adds one to the allowed ones.
function TestGroups({
  groups,
  claim,
  onAdd,
}: {
  groups: string[] | "too-many";
  claim: string;
  onAdd: (group: string) => void;
}) {
  const { t, rich } = useI18n();
  const lineStyle = { ...hint, margin: "4px 0 0" };
  if (groups === "too-many" || groups.length === 0)
    return (
      <p style={lineStyle} data-company-test-no-groups="">
        {groups === "too-many"
          ? t("settings.companySignIn.testTooMany")
          : rich("settings.companySignIn.testNoGroups", {
              claim: <Data>{claim}</Data>,
            })}
      </p>
    );
  return (
    <>
      <p style={lineStyle}>{t("settings.companySignIn.testGroups")}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
        {groups.map((group) => (
          <button
            key={group}
            type="button"
            data-company-test-group={group}
            onClick={() => onAdd(group)}
            style={{
              ...filledSecondaryBtn,
              padding: "3px 8px",
              overflowWrap: "anywhere",
              textAlign: "left",
            }}
            {...noTranslate()}
          >
            {group}
          </button>
        ))}
      </div>
    </>
  );
}
