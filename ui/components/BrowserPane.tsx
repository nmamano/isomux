import { useEffect, useRef, useState, type MouseEvent } from "react";
import { apiFetch } from "../api";
import { useI18n } from "../i18n";
import { useCan } from "../hooks/useCan";
import { useSelfUser } from "../hooks/useSelfUser";
import { useConfirmStep } from "../hooks/useConfirmStep";
import {
  CHROME_WEB_STORE_URL,
  type MemberBrowserStatus,
} from "../../shared/browser-extension-protocol";
import { sectionHeader, hint, cardStyle, codeStyle } from "./access-shared";
import {
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  filledSecondaryBtn,
  armedConfirmLook,
} from "./dialog-styles";
import { guessBrowserName } from "../browser-name";
import { Data, dataList } from "./Data";
import { homeScreenDownload } from "../home-screen-download";
import extensionManifest from "../../browser-extension/manifest.json";

// Chrome refuses to open chrome:// pages from a web page link or
// window.open, so members copy the address into the address bar.
const EXTENSIONS_PAGE = "chrome://extensions";
const EXTENSION_ZIP = "/api/me/browser/extension.zip";
const EXTENSION_ZIP_NAME = "isomux-browser.zip";

function downloadExtension(e: MouseEvent) {
  homeScreenDownload(e, EXTENSION_ZIP, EXTENSION_ZIP_NAME);
}

// The main action of each step is the primary button; a download link looks
// like one too.
const primaryLink = {
  ...dialogSaveBtn,
  display: "inline-block",
  textDecoration: "none",
};
// The ZIP download beside the store install, which is the main way.
const secondaryLink = {
  ...filledSecondaryBtn,
  display: "inline-block",
  textDecoration: "none",
};
// A row of the browsers list is as tall as its Unpair button, so the loading
// row and the first answer take the same space (the loading rule).
const ROW_MIN_HEIGHT = 32;
const stepList = {
  margin: 0,
  paddingLeft: 22,
  display: "grid",
  gap: 8,
} as const;

export function BrowserPane() {
  const { t, rich, language } = useI18n();
  // A pack that gives agents at read shows the paired browsers, not the
  // pairing or its changes.
  const agentsWrite = useCan("agents", "write");
  const self = useSelfUser();
  // Prefilled from the browser the member is on, for example Chrome on
  // Windows; empty when that is not a browser to pair.
  const defaultName = () => {
    const guess = guessBrowserName(
      navigator.userAgent,
      navigator.platform,
      navigator.maxTouchPoints ?? 0,
    );
    return guess ? t("browser.defaultName", guess) : "";
  };
  const [status, setStatus] = useState<MemberBrowserStatus>();
  const [pair, setPair] = useState<{ code: string; expiresAt: number }>();
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const mounted = useRef(false),
    serial = useRef(0);
  async function refresh() {
    const request = ++serial.current;
    try {
      const next = await apiFetch<MemberBrowserStatus>(
        "GET",
        "/api/me/browser",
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
  async function change(
    method: "POST" | "DELETE",
    path: string,
    body?: unknown,
  ) {
    setBusy(true);
    setError(false);
    setCopied(false);
    setRevealed(false);
    try {
      const result = await apiFetch<{ code: string; expiresAt: number }>(
        method,
        path,
        body,
      );
      if (!mounted.current) return;
      if (method === "POST") {
        setPair(result);
        setName(defaultName());
      }
      await refresh();
    } catch {
      if (mounted.current) setError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  // Asks the browser to load the newer extension files; the poll shows it
  // reconnect with the new version.
  async function reload(id: string) {
    setBusy(true);
    setError(false);
    try {
      await apiFetch(
        "POST",
        `/api/me/browser/browsers/${encodeURIComponent(id)}/reload`,
      );
      if (mounted.current) await refresh();
    } catch {
      if (mounted.current) setError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  // An unpaired browser is lost to agents until it pairs again: Unpair asks
  // first.
  const unpairStep = useConfirmStep();
  const [revealed, setRevealed] = useState(false);
  const [officeCopied, setOfficeCopied] = useState(false);
  const [extensionsCopied, setExtensionsCopied] = useState(false);
  const [name, setName] = useState(defaultName);
  const expired = !!pair && now >= pair.expiresAt;
  // Before the status arrives, the page draws its final layout: the store
  // listing and the extension version the server sends in production, the
  // signed-in member as owner.
  const storeUrl = status
    ? status.storeUrl
    : (CHROME_WEB_STORE_URL ?? undefined);
  const version = status?.version ?? extensionManifest.version;
  const row = {
    display: "flex",
    gap: 8,
    alignItems: "center",
    ...(agentsWrite ? { minHeight: ROW_MIN_HEIGHT } : {}),
  } as const;
  const outdatedAll = status?.browsers.filter((b) => b.outdated) ?? [];
  // Chrome updates a store install by itself: no download and no Reload.
  const outdatedStore = outdatedAll.filter((b) => b.store);
  const outdated = outdatedAll.filter((b) => !b.store);
  const reloadable =
    status?.browsers.filter((b) => b.reloadable && !b.store) ?? [];
  // Every out-of-date browser has the new files in place: only Reload is left.
  const filesInPlace =
    reloadable.length > 0 &&
    outdated.every((b) => reloadable.some((r) => r.id === b.id));
  const historyNote = (
    <p style={{ ...hint, margin: "4px 0 0" }}>{t("browser.permission")}</p>
  );
  // The ZIP install: the only steps without a store listing, folded under the
  // store's with one.
  const zipSteps = (
    <>
      <li>
        <a
          style={storeUrl ? secondaryLink : primaryLink}
          href={EXTENSION_ZIP}
          download={EXTENSION_ZIP_NAME}
          onClick={downloadExtension}
        >
          {t("browser.download", { version })}
        </a>
      </li>
      <li>{t("browser.extract")}</li>
      <li>
        {rich("browser.extensions", {
          address: (
            <>
              <Data>{EXTENSIONS_PAGE}</Data>{" "}
              <button
                data-testid="browser-extensions-copy"
                style={filledSecondaryBtn}
                onClick={() => {
                  void navigator.clipboard.writeText(EXTENSIONS_PAGE).then(
                    () => setExtensionsCopied(true),
                    () => setError(true),
                  );
                }}
              >
                {t(extensionsCopied ? "common.copied" : "common.copy")}
              </button>
            </>
          ),
        })}
      </li>
      <li>
        {t("browser.load")}
        {!storeUrl && historyNote}
      </li>
    </>
  );
  return (
    // The Integrations Browser Use tab shows the title and intro above this.
    <section
      data-testid="browser-settings"
      style={{ fontSize: 12, lineHeight: 1.6 }}
    >
      {error && <p role="alert">{t("browser.failed")}</p>}
      {agentsWrite && (
        <div style={{ ...cardStyle, marginTop: 16 }}>
          <h4 style={{ ...sectionHeader, marginBottom: 8 }}>
            {t("browser.setup")}
          </h4>
          {storeUrl ? (
            <>
              <ol style={stepList}>
                <li>
                  <a
                    style={primaryLink}
                    href={storeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t("browser.storeInstall")}
                  </a>
                  {historyNote}
                </li>
                <li>{t("browser.pin")}</li>
                <li>{t("browser.finish")}</li>
                <li>{t("browser.offerHelp")}</li>
              </ol>
              <details style={{ marginTop: 16 }}>
                <summary style={{ cursor: "pointer" }}>
                  {t("browser.developerInstall")}
                </summary>
                <ol style={{ ...stepList, marginTop: 8 }}>
                  {zipSteps}
                  <li>{t("browser.developerFinish")}</li>
                </ol>
                <p style={{ ...hint, marginTop: 16, marginBottom: 0 }}>
                  {rich("browser.storeMove", {
                    address: <Data>{EXTENSIONS_PAGE}</Data>,
                  })}
                </p>
              </details>
            </>
          ) : (
            <ol style={stepList}>
              {zipSteps}
              <li>{t("browser.pin")}</li>
              <li>{t("browser.finish")}</li>
              <li>{t("browser.offerHelp")}</li>
            </ol>
          )}
        </div>
      )}
      <div style={{ ...cardStyle, marginTop: 16 }}>
        <h4 style={sectionHeader}>{t("browser.connection")}</h4>
        <p style={hint}>
          {t("browser.owner", {
            name: status?.member.name ?? self?.name ?? "",
          })}
        </p>
        <ul
          role="status"
          data-testid="browser-state"
          data-online={status?.online}
          data-paired={status?.paired}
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
          {status?.browsers.length === 0 && (
            <li style={row}>{t("browser.unpaired")}</li>
          )}
          {status?.browsers.map((b) => (
            <li
              key={b.id}
              data-testid="browser-row"
              data-online={b.online}
              style={row}
            >
              <span style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ color: "var(--text-primary)" }}>
                  {b.name}
                </strong>{" "}
                · {t(b.online ? "browser.connected" : "browser.offline")}
                {b.pairedAt !== null && (
                  <>
                    {" "}
                    ·{" "}
                    {t("browser.pairedOn", {
                      date: new Date(b.pairedAt).toLocaleDateString(),
                    })}
                  </>
                )}
                {b.agentTabs && (
                  <span data-testid="browser-agent-tabs">
                    {" "}
                    ·{" "}
                    {t("browser.agentTabsSetting", {
                      scope:
                        b.agentTabs === "members"
                          ? t("browser.myAgentsAnd", {
                              members: new Intl.ListFormat(language, {
                                type: "conjunction",
                              }).format((b.members ?? []).map((m) => m.name)),
                            })
                          : t(
                              b.agentTabs === "office"
                                ? "browser.allAgents"
                                : "browser.myAgents",
                            ),
                    })}
                  </span>
                )}
              </span>
              {agentsWrite && (
                <button
                  data-testid="browser-revoke"
                  {...unpairStep.bind(b.id)}
                  style={{
                    ...filledSecondaryBtn,
                    ...(unpairStep.armed === b.id ? armedConfirmLook : {}),
                  }}
                  disabled={busy}
                  onClick={() =>
                    unpairStep.confirm(
                      b.id,
                      () =>
                        void change(
                          "DELETE",
                          `/api/me/browser/browsers/${encodeURIComponent(b.id)}`,
                        ),
                    )
                  }
                >
                  {t(
                    unpairStep.armed === b.id
                      ? "common.confirmQuestion"
                      : "browser.unpair",
                  )}
                </button>
              )}
            </li>
          ))}
        </ul>
        {/* Under the list it is about, so nothing above it moves when
            the status arrives (the loading rule). */}
        {outdatedAll.length > 0 && (
          <div
            role="status"
            data-testid="browser-update"
            style={{
              ...cardStyle,
              marginTop: 0,
              marginBottom: agentsWrite ? 16 : 0,
            }}
          >
            {outdatedStore.length > 0 && (
              <p style={{ margin: 0 }}>
                {rich("browser.outdatedStore", {
                  names: dataList(outdatedStore.map((b) => b.name)),
                })}
              </p>
            )}
            {outdated.length > 0 && (
              <p style={{ margin: outdatedStore.length > 0 ? "8px 0 0" : 0 }}>
                {rich("browser.outdated", {
                  names: dataList(outdated.map((b) => b.name)),
                })}
              </p>
            )}
            {outdated.length > 0 && !filesInPlace && (
              <>
                <a
                  style={{ ...primaryLink, marginTop: 8 }}
                  href={EXTENSION_ZIP}
                  download={EXTENSION_ZIP_NAME}
                  onClick={downloadExtension}
                >
                  {t("browser.download", { version })}
                </a>
                <p style={{ ...hint, marginBottom: 0 }}>
                  {t("browser.updateSteps")}
                </p>
              </>
            )}
            {reloadable.length > 0 && agentsWrite && (
              <>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    marginTop: 8,
                  }}
                >
                  {reloadable.map((b) => (
                    <button
                      key={b.id}
                      data-testid="browser-reload"
                      style={filledSecondaryBtn}
                      disabled={busy}
                      onClick={() => void reload(b.id)}
                    >
                      {t("browser.reloadBrowser", { name: b.name })}
                    </button>
                  ))}
                </div>
                <p style={{ ...hint, marginBottom: 0 }}>
                  {t("browser.reloadNote")}
                </p>
              </>
            )}
          </div>
        )}
        {agentsWrite && (
          <>
            <div style={dialogLabel}>{t("browser.office")}</div>
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginBottom: 16,
              }}
            >
              <code data-testid="browser-office" style={codeStyle}>
                {window.location.origin}
              </code>
              <button
                style={{ ...filledSecondaryBtn, flexShrink: 0 }}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(window.location.origin)
                    .then(
                      () => setOfficeCopied(true),
                      () => setError(true),
                    );
                }}
              >
                {t(officeCopied ? "common.copied" : "common.copy")}
              </button>
            </div>
            <label style={dialogLabel} htmlFor="browser-name">
              {t("browser.name")}
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                id="browser-name"
                data-testid="browser-name"
                style={{ ...dialogInput, minWidth: 0 }}
                maxLength={40}
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <button
                data-testid="browser-pair"
                style={{ ...dialogSaveBtn, flexShrink: 0 }}
                disabled={busy || !status}
                onClick={() =>
                  void change("POST", "/api/me/browser/pair", { name })
                }
              >
                {t("browser.generate")}
              </button>
            </div>
            <p style={hint}>{t("browser.nameHint")}</p>
            {pair && (
              <div style={{ marginTop: 16 }}>
                <p style={hint}>{t("browser.pairHelp")}</p>
                <label style={dialogLabel} htmlFor="browser-code">
                  {t("browser.code")}
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="browser-code"
                    data-testid="browser-code"
                    style={{ ...dialogInput, minWidth: 0 }}
                    type={revealed ? "text" : "password"}
                    autoComplete="off"
                    readOnly
                    value={expired ? "" : pair.code}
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
                      void navigator.clipboard.writeText(pair.code).then(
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
      <p style={hint}>{t("browser.retained")}</p>
    </section>
  );
}
