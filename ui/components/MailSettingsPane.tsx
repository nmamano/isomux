// Settings -> Office -> Mail (task 3be8a01f): the mail account the office
// sends sign-in mail through, over SMTP. Presets fill the server, port and
// security of common providers. The password is never sent back: the field
// starts empty and an empty field keeps the saved one. A Hosted office may
// instead paste a key for Hosted Isomux's mail relay (part 6); the key is
// never sent back either. Server side: the mailSettings.* routes.
//
// The fields edit the one saved account and save through the page's save
// footer, like every Settings part (task 3afe972e). Send test mail and Turn
// off act at once on what is saved. Your own sign-in email, where the test
// mail goes, is in You > Sign-in.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  MailMode,
  MailSettingsReq,
  MailSettingsWire,
  MailTestRes,
  MailTls,
} from "../../shared/contract-shapes.ts";
import { formatSince, SettingsLink } from "./access-shared.tsx";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  dialogInput,
  dialogLabel,
} from "./dialog-styles.ts";
import { MaskedInput } from "./MaskedInput.tsx";
import { useUnsavedChangesPrompt } from "./UnsavedChangesPrompt.tsx";
import { SettingsFormLayout, SettingsSaveFooter } from "./SettingsItemPage.tsx";
import { getMailLayout, setMailLayout } from "../device-settings.ts";

// Each preset checked against the provider's own help pages (2026-11-28).
// From is the account's own address: Gmail rewrites any other From.
const PRESETS = {
  gmail: { host: "smtp.gmail.com", port: 465, tls: "implicit" },
  fastmail: { host: "smtp.fastmail.com", port: 465, tls: "implicit" },
  icloud: { host: "smtp.mail.me.com", port: 587, tls: "starttls" },
} as const satisfies Record<
  string,
  { host: string; port: number; tls: MailTls }
>;
type Preset = keyof typeof PRESETS | "other";

const GMAIL_APP_PASSWORDS = "https://myaccount.google.com/apppasswords";
const CLOUD = "https://cloud.isomux.com";

// The form's fields as the saved account fills them; the footer compares
// the form with it.
interface MailForm {
  mode: MailMode;
  preset: Preset;
  host: string;
  port: string;
  tls: MailTls;
  user: string;
  from: string;
}

export function MailSettingsPane({
  closeRef,
  onOpenOwnEmail,
}: {
  closeRef?: React.MutableRefObject<((after?: () => void) => void) | null>;
  // Opens your own sign-in email (You > Sign-in).
  onOpenOwnEmail: () => void;
}) {
  const { t, rich } = useI18n();
  const i18n = useI18n();
  const [saved, setSaved] = useState<MailSettingsWire | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [preset, setPreset] = useState<Preset>("gmail");
  const [host, setHost] = useState<string>(PRESETS.gmail.host);
  const [port, setPort] = useState<string>(String(PRESETS.gmail.port));
  const [tls, setTls] = useState<MailTls>(PRESETS.gmail.tls);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState("");
  // While the settings load, the pane shows the form it showed last on this
  // device, so it keeps its shape when they arrive.
  const [held] = useState(getMailLayout);
  const [mode, setMode] = useState<MailMode>(held.mode);
  const [relayKey, setRelayKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [didSave, setDidSave] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The result of Send test mail or Turn off.
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const mounted = useRef(true);
  const offStep = useConfirmStep();
  const form: MailForm = { mode, preset, host, port, tls, user, from };
  // The form as the saved account filled it; null until the settings load.
  const [baseline, setBaseline] = useState<MailForm | null>(null);

  // The baseline as of the last adopt, for an adopt in the same event.
  const baselineRef = useRef<MailForm | null>(null);

  function fill(next: MailForm) {
    setMode(next.mode);
    setPreset(next.preset);
    setHost(next.host);
    setPort(next.port);
    setTls(next.tls);
    setUser(next.user);
    setFrom(next.from);
    setPassword("");
    setRelayKey("");
  }

  function adopt(next: MailSettingsWire) {
    setSaved(next);
    const nextMode = next.mode ?? (next.relayAvailable ? "relay" : "smtp");
    setMailLayout({
      relayAvailable: next.relayAvailable,
      mode: nextMode,
      configured: next.configured,
    });
    // An account that is not SMTP keeps the SMTP fields the form holds.
    const smtp = next.configured && next.mode === "smtp";
    const filled: MailForm = smtp
      ? {
          mode: nextMode,
          preset: (next.preset as Preset | null) ?? "other",
          host: next.host ?? "",
          port: String(next.port ?? ""),
          tls: next.tls ?? "implicit",
          user: next.user ?? "",
          from: next.from ?? "",
        }
      : { ...(baselineRef.current ?? form), mode: nextMode };
    baselineRef.current = filled;
    setBaseline(filled);
    fill(filled);
  }

  function load() {
    apiFetch<MailSettingsWire>("GET", "/api/mail-settings")
      .then((next) => {
        if (mounted.current) adopt(next);
      })
      .catch(() => {
        if (mounted.current) setLoadFailed(true);
      });
  }

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, []);

  function pick(next: Preset) {
    setPreset(next);
    if (next === "other") return;
    setHost(PRESETS[next].host);
    setPort(String(PRESETS[next].port));
    setTls(PRESETS[next].tls);
  }

  // Send test mail and Turn off: their result shows under their row.
  async function run(work: () => Promise<string | null>) {
    setBusy(true);
    setStatus(null);
    try {
      const text = await work();
      if (mounted.current && text) setStatus({ ok: true, text });
    } catch (e) {
      if (mounted.current)
        setStatus({
          ok: false,
          text: e instanceof ApiError ? e.message : t("common.saveFailed"),
        });
      load();
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setSaving(true);
    setSaveError(null);
    setStatus(null);
    try {
      const body: MailSettingsReq =
        mode === "relay"
          ? {
              mode: "relay",
              ...(relayKey.trim() ? { key: relayKey.trim() } : {}),
            }
          : {
              mode: "smtp",
              host: host.trim(),
              port: Number(port),
              tls,
              user: user.trim(),
              // The account's own address, unless the owner typed another.
              from: (preset === "gmail" ? user : from || user).trim(),
              preset: preset === "other" ? null : preset,
              ...(password ? { password } : {}),
            };
      const next = await apiFetch<MailSettingsWire>(
        "PUT",
        "/api/mail-settings",
        body,
      );
      if (mounted.current) {
        adopt(next);
        setDidSave(true);
      }
    } catch (e) {
      if (mounted.current)
        setSaveError(
          e instanceof ApiError ? e.message : t("common.saveFailed"),
        );
    } finally {
      if (mounted.current) {
        setBusy(false);
        setSaving(false);
      }
    }
  }

  const turnOff = () =>
    run(async () => {
      await apiFetch<void>("DELETE", "/api/mail-settings");
      if (mounted.current) {
        setSaved((s) =>
          s
            ? {
                ...s,
                configured: false,
                mode: null,
                passwordSet: false,
                keySet: false,
              }
            : s,
        );
        // The form as it stands is what is saved now: a clean footer.
        setPassword("");
        setRelayKey("");
        baselineRef.current = form;
        setBaseline(form);
        setMailLayout({
          relayAvailable: saved?.relayAvailable ?? false,
          mode,
          configured: false,
        });
      }
      // The state line says mail is off.
      return null;
    });

  const test = () =>
    run(async () => {
      const res = await apiFetch<MailTestRes>(
        "POST",
        "/api/mail-settings/test",
      );
      return res.confirm
        ? t("settings.mail.testConfirm", { email: res.sentTo })
        : t("settings.mail.testSent", { email: res.sentTo });
    });

  const keyKept = saved?.mode === "relay" && saved.keySet;
  const canSave =
    mode === "relay"
      ? !!relayKey.trim() || keyKept
      : !!host.trim() &&
        !!port &&
        !!user.trim() &&
        (!!password || (saved?.mode === "smtp" && saved.passwordSet));

  // Until the settings arrive, the form draws with its defaults, disabled
  // and dimmed, so the view keeps its layout.
  const loading = !saved;
  const configured = saved ? saved.configured : held.configured;
  const dirty =
    baseline !== null &&
    (!!password ||
      !!relayKey ||
      (Object.keys(form) as (keyof MailForm)[]).some(
        (k) => form[k] !== baseline[k],
      ));
  const discardPrompt = useUnsavedChangesPrompt(dirty, {
    closeRef,
    onDiscard: () => {
      if (baseline) fill(baseline);
      setSaveError(null);
    },
  });
  // What is saved, in one line.
  const stateLine = !saved
    ? "\u00a0"
    : !saved.configured
      ? t("settings.mail.stateOff")
      : saved.mode === "relay"
        ? t("settings.mail.stateRelay")
        : t("settings.mail.stateSmtp", { from: saved.from ?? "" });
  // A Hosted office chooses first; the SMTP intro then goes with its form.
  const relayShown = saved ? saved.relayAvailable : held.relayAvailable;
  const intro = <p style={dialogHint}>{t("settings.mail.intro")}</p>;

  const field = (label: string, input: React.ReactNode) => (
    <label style={{ ...dialogLabel, display: "block", marginTop: 12 }}>
      {label}
      {input}
    </label>
  );

  return (
    <SettingsFormLayout
      footer={
        <SettingsSaveFooter
          error={saveError}
          prompt={discardPrompt}
          dirty={dirty}
          saving={saving}
          saved={didSave}
          canSave={canSave && !loading && !busy}
          onCancel={() => {
            if (baseline) fill(baseline);
            setSaveError(null);
          }}
          onSave={() => void save()}
        />
      }
    >
      <div data-mail-settings="">
        <h4 className="agent-settings-group-title">
          {t("settings.mail.title")}
        </h4>
        <p
          data-mail-state=""
          style={{
            ...dialogHint,
            margin: "8px 0 0",
            color: "var(--text-primary)",
          }}
        >
          {stateLine}
        </p>
        {!relayShown && intro}

        {loadFailed ? (
          <p style={dialogHint}>{t("settings.mail.loadFailed")}</p>
        ) : (
          <fieldset
            disabled={loading}
            data-mail-form=""
            style={{
              border: 0,
              padding: 0,
              margin: 0,
              minWidth: 0,
              opacity: loading ? 0.5 : 1,
            }}
          >
            {relayShown && (
              <div
                role="radiogroup"
                style={{
                  display: "flex",
                  gap: 16,
                  flexWrap: "wrap",
                  marginTop: 12,
                }}
              >
                {(["relay", "smtp"] as const).map((m) => (
                  <label
                    key={m}
                    style={{ ...dialogLabel, display: "flex", gap: 6 }}
                  >
                    <input
                      type="radio"
                      name="mail-mode"
                      value={m}
                      checked={mode === m}
                      disabled={busy}
                      onChange={() => setMode(m)}
                    />
                    {t(
                      m === "relay"
                        ? "settings.mail.modeRelay"
                        : "settings.mail.modeSmtp",
                    )}
                  </label>
                ))}
              </div>
            )}
            {mode === "relay" ? (
              <>
                {field(
                  t("settings.mail.relayKey"),
                  <MaskedInput
                    data-mail-relay-key=""
                    value={relayKey}
                    disabled={busy}
                    onChange={(e) => setRelayKey(e.target.value)}
                    placeholder={
                      keyKept ? t("settings.mail.passwordKeep") : undefined
                    }
                    style={dialogInput}
                  />,
                )}
                <p
                  style={dialogHint}
                  {...(keyKept ? { "data-mail-relay-key-set": "" } : {})}
                >
                  {rich("settings.mail.relayHint", {
                    link: (
                      <a href={CLOUD} target="_blank" rel="noreferrer">
                        {CLOUD.replace("https://", "")}
                      </a>
                    ),
                  })}
                </p>
              </>
            ) : (
              <>
                {relayShown && intro}
                {field(
                  t("settings.mail.provider"),
                  <select
                    value={preset}
                    disabled={busy}
                    onChange={(e) => pick(e.target.value as Preset)}
                    style={dialogInput}
                  >
                    <option value="gmail">Gmail</option>
                    <option value="fastmail">Fastmail</option>
                    <option value="icloud">iCloud</option>
                    <option value="other">
                      {t("settings.mail.providerOther")}
                    </option>
                  </select>,
                )}
                {preset === "gmail" && (
                  <p style={dialogHint}>
                    {rich("settings.mail.gmailHint", {
                      link: (
                        <a
                          href={GMAIL_APP_PASSWORDS}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {GMAIL_APP_PASSWORDS.replace("https://", "")}
                        </a>
                      ),
                    })}
                  </p>
                )}
                {(preset === "fastmail" || preset === "icloud") && (
                  <p style={dialogHint}>{t("settings.mail.appPasswordHint")}</p>
                )}
                {preset === "other" && (
                  <>
                    {field(
                      t("settings.mail.host"),
                      <input
                        value={host}
                        disabled={busy}
                        onChange={(e) => setHost(e.target.value)}
                        style={dialogInput}
                      />,
                    )}
                    {field(
                      t("settings.mail.port"),
                      <input
                        value={port}
                        inputMode="numeric"
                        disabled={busy}
                        onChange={(e) =>
                          setPort(e.target.value.replace(/\D/g, ""))
                        }
                        style={dialogInput}
                      />,
                    )}
                    {field(
                      t("settings.mail.security"),
                      <select
                        value={tls}
                        disabled={busy}
                        onChange={(e) => setTls(e.target.value as MailTls)}
                        style={dialogInput}
                      >
                        <option value="implicit">
                          {t("settings.mail.tlsImplicit")}
                        </option>
                        <option value="starttls">
                          {t("settings.mail.tlsStarttls")}
                        </option>
                        <option value="none">
                          {t("settings.mail.tlsNone")}
                        </option>
                      </select>,
                    )}
                  </>
                )}
                {field(
                  preset === "other"
                    ? t("settings.mail.userName")
                    : t("settings.mail.user"),
                  <input
                    value={user}
                    disabled={busy}
                    onChange={(e) => setUser(e.target.value)}
                    placeholder={t("settings.memberEmail.placeholder")}
                    style={dialogInput}
                  />,
                )}
                {field(
                  t("settings.mail.password"),
                  <MaskedInput
                    value={password}
                    disabled={busy}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      saved?.passwordSet
                        ? t("settings.mail.passwordKeep")
                        : undefined
                    }
                    style={dialogInput}
                  />,
                )}
                {preset !== "gmail" &&
                  field(
                    t("settings.mail.from"),
                    <input
                      value={from}
                      disabled={busy}
                      onChange={(e) => setFrom(e.target.value)}
                      placeholder={
                        user || t("settings.memberEmail.placeholder")
                      }
                      style={dialogInput}
                    />,
                  )}
              </>
            )}

            {configured && (
              <>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    flexWrap: "wrap",
                    marginTop: 16,
                  }}
                >
                  <button
                    type="button"
                    data-mail-test=""
                    // It tests the saved account, not the edits.
                    disabled={busy || dirty}
                    onClick={() => void test()}
                    style={cardActionBtn}
                  >
                    {t("settings.mail.test")}
                  </button>
                  <button
                    {...offStep.bind("off")}
                    type="button"
                    disabled={busy}
                    onClick={() => offStep.confirm("off", () => void turnOff())}
                    style={{
                      ...cardActionBtn,
                      ...(offStep.armed === "off" ? armedConfirmLook : {}),
                    }}
                  >
                    {t(
                      offStep.armed === "off"
                        ? "common.confirmQuestion"
                        : "settings.mail.turnOff",
                    )}
                  </button>
                </div>
                <p style={{ ...dialogHint, margin: "8px 0 0" }}>
                  {rich("settings.mail.yourEmailHint", {
                    link: (chunk) => (
                      <SettingsLink
                        label={chunk}
                        onGo={onOpenOwnEmail}
                        marker="data-mail-own-email-link"
                      />
                    ),
                  })}
                </p>
              </>
            )}
            {status && (
              <p
                role="status"
                style={{
                  ...dialogHint,
                  margin: "8px 0 0",
                  color: status.ok ? undefined : "var(--red-text)",
                }}
              >
                {status.text}
              </p>
            )}
            {saved?.lastError && (
              <p
                style={{
                  ...dialogHint,
                  margin: "8px 0 0",
                  color: "var(--red-text)",
                }}
              >
                {t("settings.mail.lastError", {
                  when: formatSince(i18n, saved.lastError.at),
                  message: saved.lastError.message,
                })}
              </p>
            )}
          </fieldset>
        )}
      </div>
    </SettingsFormLayout>
  );
}
