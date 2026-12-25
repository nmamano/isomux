// Asks once which browser outside links open in, and asks again when Chrome
// did not open (ui/open-in-browser.ts). It sits above every other view: a
// link in the file viewer or in a dialog brings it up too.

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  closeBrowserSheet,
  pickBrowser,
  readBrowserSheet,
  subscribeBrowserSheet,
} from "../open-in-browser.ts";
import { claimEscape } from "../escape-layer.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useVisibleArea } from "../visible-area.ts";
import { BROWSERS } from "./BrowserChoice.tsx";
import { filledSecondaryBtn } from "./dialog-styles.ts";
import { Portal } from "./Portal.tsx";

export function OpenLinksSheet(): React.ReactElement | null {
  const { step } = useSyncExternalStore(
    subscribeBrowserSheet,
    readBrowserSheet,
    readBrowserSheet,
  );
  if (step === "closed") return null;
  return (
    <Portal>
      <Sheet failed={step === "failed"} />
    </Portal>
  );
}

function Sheet({ failed }: { failed: boolean }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // Above the keyboard until it closes: a link can be tapped while it is up.
  const visible = useVisibleArea(true);
  useEffect(() => claimEscape(closeBrowserSheet), []);
  // The focus leaves the text field under the sheet, which closes the
  // keyboard.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  return (
    <div
      data-open-links-backdrop=""
      onClick={(e) => {
        if (e.target === e.currentTarget) closeBrowserSheet();
      }}
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        top: visible?.top ?? 0,
        bottom: visible ? window.innerHeight - visible.top - visible.height : 0,
        // Above the phone's top bar (10000).
        zIndex: 10001,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        animation: "fadeIn 0.2s ease",
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="open-links-title"
        tabIndex={-1}
        data-open-links-sheet=""
        style={{
          width: "100%",
          maxWidth: 480,
          boxSizing: "border-box",
          padding: "18px 20px calc(18px + env(safe-area-inset-bottom, 0px))",
          borderRadius: "16px 16px 0 0",
          border: "1px solid var(--border-light)",
          borderBottom: "none",
          background: "var(--bg-surface-solid)",
          boxShadow: "0 -8px 40px var(--shadow-heavy)",
          fontFamily: "var(--font-ui)",
          color: "var(--text-primary)",
          outline: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <h3
            id="open-links-title"
            style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 17 }}
          >
            {t("links.openIn")}
          </h3>
          <button
            type="button"
            data-open-links-close=""
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={closeBrowserSheet}
            style={CLOSE_BUTTON}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path
                d="M2 2l8 8M10 2l-8 8"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        {failed && (
          <p
            role="alert"
            data-open-links-failed=""
            style={{ margin: "8px 0 0", fontSize: 14 }}
          >
            {t("links.chromeDidNotOpen")}
          </p>
        )}
        <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
          {BROWSERS.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              data-floor-browser-option={id}
              onClick={() => pickBrowser(id)}
              {...noTranslate()}
              style={PICK_BUTTON}
            >
              {name}
            </button>
          ))}
        </div>
        {!failed && (
          <p
            style={{
              margin: "12px 0 0",
              fontSize: 12,
              color: "var(--text-muted)",
            }}
          >
            {t("links.changeLater", {
              settings: t("common.settings"),
              you: t("common.you"),
              device: t("settings.sidebar.thisDevice"),
            })}
          </p>
        )}
      </div>
    </div>
  );
}

const CLOSE_BUTTON: CSSProperties = {
  ...filledSecondaryBtn,
  flex: "none",
  width: 32,
  height: 32,
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const PICK_BUTTON: CSSProperties = {
  ...filledSecondaryBtn,
  flex: 1,
  minHeight: 48,
  borderRadius: 12,
  color: "var(--text-primary)",
  fontFamily: "var(--font-ui)",
  fontSize: 16,
  fontWeight: 600,
};
