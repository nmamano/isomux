// Settings -> Office -> Mail (task 3be8a01f): the mail account the office
// sends sign-in mail through, over SMTP. Presets fill the server, port and
// security of common providers. The password is never sent back: the field
// starts empty and an empty field keeps the saved one. Server side: the
// mailSettings.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  MailSettingsReq,
  MailSettingsWire,
  MailTestRes,
  MailTls,
} from "../../shared/contract-shapes.ts";
import { formatSince } from "./access-shared.tsx";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  settingsSectionTitle,
} from "./dialog-styles.ts";
import { MaskedInput } from "./MaskedInput.tsx";
import { MemberEmailSection } from "./MemberEmailSection.tsx";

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

export function MailSettingsPane() {
  const { t, rich } = useI18n();
  const i18n = useI18n();
  const { sessionContext } = useAppState();
  const [saved, setSaved] = useState<MailSettingsWire | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [preset, setPreset] = useState<Preset>("gmail");
  const [host, setHost] = useState<string>(PRESETS.gmail.host);
  const [port, setPort] = useState<string>(String(PRESETS.gmail.port));
  const [tls, setTls] = useState<MailTls>(PRESETS.gmail.tls);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const mounted = useRef(true);
  const offStep = useConfirmStep();

  function adopt(next: MailSettingsWire) {
    setSaved(next);
    setPassword("");
    if (!next.configured) return;
    setPreset((next.preset as Preset | null) ?? "other");
    setHost(next.host ?? "");
    setPort(String(next.port ?? ""));
    setTls(next.tls ?? "implicit");
    setUser(next.user ?? "");
    setFrom(next.from ?? "");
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

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setStatus(null);
    try {
      const text = await work();
      if (mounted.current) setStatus({ ok: true, text });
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

  const save = () =>
    run(async () => {
      const body: MailSettingsReq = {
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
      if (mounted.current) adopt(next);
      return t("settings.mail.saved");
    });

  const turnOff = () =>
    run(async () => {
      await apiFetch<void>("DELETE", "/api/mail-settings");
      if (mounted.current) {
        setSaved((s) =>
          s ? { ...s, configured: false, passwordSet: false } : s,
        );
        setPassword("");
      }
      return t("settings.mail.turnedOff");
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

  const canSave =
    !!host.trim() &&
    !!port &&
    !!user.trim() &&
    (!!password || !!saved?.passwordSet);

  // Until the settings arrive, the form draws with its defaults, disabled
  // and dimmed, so the view keeps its layout.
  const loading = !saved;

  const field = (label: string, input: React.ReactNode) => (
    <label style={{ ...dialogLabel, display: "block", marginTop: 12 }}>
      {label}
      {input}
    </label>
  );

  return (
    <div data-mail-settings="">
      <h4 style={settingsSectionTitle}>{t("settings.mail.title")}</h4>
      <p style={dialogHint}>{t("settings.mail.intro")}</p>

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
              <option value="other">{t("settings.mail.providerOther")}</option>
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
                  onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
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
                  <option value="none">{t("settings.mail.tlsNone")}</option>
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
                saved?.passwordSet ? t("settings.mail.passwordKeep") : undefined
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
                placeholder={user || t("settings.memberEmail.placeholder")}
                style={dialogInput}
              />,
            )}

          <div
            style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}
          >
            <button
              type="button"
              disabled={busy || !canSave}
              onClick={() => void save()}
              style={dialogSaveBtn}
            >
              {busy ? t("common.saving") : t("common.save")}
            </button>
            {saved?.configured && (
              <>
                <button
                  type="button"
                  data-mail-test=""
                  disabled={busy}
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
              </>
            )}
          </div>
          {status && (
            <p
              role="status"
              style={{
                ...dialogHint,
                color: status.ok ? undefined : "var(--red-text)",
              }}
            >
              {status.text}
            </p>
          )}
          {saved?.lastError && (
            <p style={{ ...dialogHint, color: "var(--red-text)" }}>
              {t("settings.mail.lastError", {
                when: formatSince(i18n, saved.lastError.at),
                message: saved.lastError.message,
              })}
            </p>
          )}

          {saved?.configured && sessionContext && (
            <>
              <p style={{ ...dialogHint, marginTop: 18 }}>
                {t("settings.mail.yourEmailHint")}
              </p>
              <MemberEmailSection
                username={sessionContext.username}
                canEdit
                pendingSignIn={false}
              />
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
