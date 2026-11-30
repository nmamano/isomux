import { useEffect, useRef, useState, type MouseEvent } from "react";
import { apiFetch } from "../api";
import { useI18n } from "../i18n";
import { useCan } from "../hooks/useCan";
import { useConfirmStep } from "../hooks/useConfirmStep";
import type { MemberComputerStatus } from "../../shared/computer-protocol";
import { sectionHeader, hint, cardStyle } from "./access-shared";
import {
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  filledSecondaryBtn,
  armedConfirmLook,
} from "./dialog-styles";
import { homeScreenDownload } from "../home-screen-download";
import { guessCompanionOs } from "../browser-name";
import { dataList } from "./Data";

// Computer use (internal-docs/computer-use.md): the companion download, a
// pairing key, and the member's paired computers.
const COMPANION_EXE = "/api/me/computer/companion.exe";
const COMPANION_EXE_NAME = "isomux-companion.exe";
const COMPANION_MAC = "/api/me/computer/companion-mac.zip";
const COMPANION_MAC_NAME = "isomux-companion-mac.zip";

function downloadCompanion(e: MouseEvent) {
  homeScreenDownload(e, COMPANION_EXE, COMPANION_EXE_NAME);
}
function downloadMacCompanion(e: MouseEvent) {
  homeScreenDownload(e, COMPANION_MAC, COMPANION_MAC_NAME);
}

// The download for the member's computer is primary, the other secondary; both
// primary when the browser does not say. Both links are the same size: the
// primary one takes the secondary one's border width, transparent.
const primaryLink = {
  ...dialogSaveBtn,
  border: "1px solid transparent",
  display: "inline-block",
  textDecoration: "none",
};
const secondaryLink = {
  ...filledSecondaryBtn,
  display: "inline-block",
  textDecoration: "none",
};
// A row of the computers list is as tall as its Unpair button, so the loading
// row and the first answer take the same space (the loading rule).
const ROW_MIN_HEIGHT = 32;
const stepList = {
  margin: 0,
  paddingLeft: 22,
  display: "grid",
  gap: 8,
} as const;

export function ComputerPane() {
  const { t, rich } = useI18n();
  const agentsWrite = useCan("agents", "write");
  const [status, setStatus] = useState<MemberComputerStatus>();
  const [pair, setPair] = useState<{ key: string; expiresAt: number }>();
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false),
    [revealed, setRevealed] = useState(false);
  const mounted = useRef(false),
    serial = useRef(0);
  const unpairStep = useConfirmStep();
  const os = guessCompanionOs(
    navigator.userAgent,
    navigator.platform,
    navigator.maxTouchPoints ?? 0,
  );
  const exeHighlighted = os !== "mac",
    macHighlighted = os !== "windows";

  async function refresh() {
    const request = ++serial.current;
    try {
      const next = await apiFetch<MemberComputerStatus>(
        "GET",
        "/api/me/computer",
      );
      if (mounted.current && request === serial.current) {
        setStatus(next);
        setError(false);
      }
    } catch {
      if (mounted.current && request === serial.current) {
        setStatus(undefined);
        setError(true);
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refresh);
    const timer = setInterval(() => {
      setNow(Date.now());
      void refresh();
    }, 2000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, []);

  async function change(method: "POST" | "DELETE", path: string) {
    setBusy(true);
    setError(false);
    setCopied(false);
    setRevealed(false);
    try {
      const result = await apiFetch<{ key: string; expiresAt: number }>(
        method,
        path,
        method === "POST" ? {} : undefined,
      );
      if (!mounted.current) return;
      if (method === "POST") setPair(result);
      await refresh();
    } catch {
      if (mounted.current) setError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const expired = !!pair && now >= pair.expiresAt;
  const outdated = status?.computers.filter((c) => c.outdated) ?? [];
  const row = {
    display: "flex",
    gap: 8,
    alignItems: "center",
    ...(agentsWrite ? { minHeight: ROW_MIN_HEIGHT } : {}),
  } as const;
  return (
    // The Integrations Computer Use tab shows the title and intro above this.
    <section
      data-testid="computer-settings"
      style={{ fontSize: 12, lineHeight: 1.6 }}
    >
      {error && <p role="alert">{t("computer.failed")}</p>}
      {agentsWrite && (
        <div style={{ ...cardStyle, marginTop: 16 }}>
          <h4 style={{ ...sectionHeader, marginBottom: 8 }}>
            {t("computer.setup")}
          </h4>
          <ol style={stepList}>
            <li>
              <span
                style={{ display: "inline-flex", flexWrap: "wrap", gap: 8 }}
              >
                <a
                  style={exeHighlighted ? primaryLink : secondaryLink}
                  data-highlighted={exeHighlighted}
                  href={COMPANION_EXE}
                  download={COMPANION_EXE_NAME}
                  onClick={downloadCompanion}
                >
                  {t("computer.download")}
                </a>
                <a
                  style={macHighlighted ? primaryLink : secondaryLink}
                  data-highlighted={macHighlighted}
                  href={COMPANION_MAC}
                  download={COMPANION_MAC_NAME}
                  onClick={downloadMacCompanion}
                >
                  {t("computer.downloadMac")}
                </a>
              </span>
            </li>
            <li>
              {t("computer.run")}
              <br />
              {t("computer.runMac")}
            </li>
            <li>{t("computer.pairStep")}</li>
            <li>{t("computer.switchesMac")}</li>
          </ol>
          <p style={{ ...hint, marginTop: 16, marginBottom: 0 }}>
            {t("computer.autostart")}
          </p>
        </div>
      )}
      <div style={{ ...cardStyle, marginTop: 16 }}>
        <h4 style={sectionHeader}>{t("computer.connection")}</h4>
        <ul
          role="status"
          data-testid="computer-state"
          style={{
            margin: "16px 0",
            padding: 0,
            listStyle: "none",
            display: "grid",
            gap: 8,
            color: "var(--text-secondary)",
          }}
        >
          {!status && <li style={row}>{t("common.loading")}</li>}
          {status?.computers.length === 0 && (
            <li style={row}>{t("computer.none")}</li>
          )}
          {status?.computers.map((c) => (
            <li
              key={c.id}
              data-testid="computer-row"
              data-online={c.online}
              style={row}
            >
              <span style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ color: "var(--text-primary)" }}>
                  {c.name}
                </strong>{" "}
                · {t(c.online ? "browser.connected" : "browser.offline")} ·{" "}
                {t("browser.pairedOn", {
                  date: new Date(c.pairedAt).toLocaleDateString(),
                })}
              </span>
              {agentsWrite && (
                <button
                  data-testid="computer-revoke"
                  {...unpairStep.bind(c.id)}
                  style={{
                    ...filledSecondaryBtn,
                    ...(unpairStep.armed === c.id ? armedConfirmLook : {}),
                  }}
                  disabled={busy}
                  onClick={() =>
                    unpairStep.confirm(
                      c.id,
                      () =>
                        void change(
                          "DELETE",
                          `/api/me/computer/computers/${encodeURIComponent(c.id)}`,
                        ),
                    )
                  }
                >
                  {t(
                    unpairStep.armed === c.id
                      ? "common.confirmQuestion"
                      : "computer.unpair",
                  )}
                </button>
              )}
            </li>
          ))}
        </ul>
        {/* Under the list it is about, so nothing above it moves when the
            status arrives (the loading rule). */}
        {outdated.length > 0 && (
          <p
            role="status"
            data-testid="computer-update"
            style={{ ...cardStyle, marginTop: 0, marginBottom: 16 }}
          >
            {rich("computer.outdated", {
              names: dataList(outdated.map((c) => c.name)),
            })}
          </p>
        )}
        {agentsWrite && (
          <>
            <button
              data-testid="computer-pair"
              style={dialogSaveBtn}
              disabled={busy || !status}
              onClick={() => void change("POST", "/api/me/computer/pair")}
            >
              {t("computer.generate")}
            </button>
            {pair && (
              <div style={{ marginTop: 16 }}>
                <label style={dialogLabel} htmlFor="computer-key">
                  {t("computer.key")}
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="computer-key"
                    data-testid="computer-key"
                    style={{ ...dialogInput, minWidth: 0 }}
                    type={revealed ? "text" : "password"}
                    autoComplete="off"
                    readOnly
                    value={expired ? "" : pair.key}
                  />
                  <button
                    style={{ ...filledSecondaryBtn, flexShrink: 0 }}
                    disabled={expired}
                    aria-pressed={revealed}
                    onClick={() => setRevealed(!revealed)}
                  >
                    {t(revealed ? "browser.hide" : "browser.show")}
                  </button>
                  <button
                    style={{ ...dialogSaveBtn, flexShrink: 0 }}
                    disabled={expired}
                    onClick={() => {
                      void navigator.clipboard.writeText(pair.key).then(
                        () => setCopied(true),
                        () => setError(true),
                      );
                    }}
                  >
                    {t(copied ? "common.copied" : "common.copy")}
                  </button>
                </div>
                <p style={hint}>
                  {expired
                    ? t("browser.expired")
                    : t("browser.expires", {
                        time: new Date(pair.expiresAt).toLocaleTimeString(),
                      })}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
