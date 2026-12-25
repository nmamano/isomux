"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { webTranslatorFor } from "../lib/i18n/rich";

/**
 * Where the customer saves the private half of their server administrator key.
 * The caller makes the key, shows the title and the errors, and decides what a
 * saved key unlocks.
 */
export function ServerKeyBox({
  language,
  officeName,
  privateKey,
  taken,
  onTaken,
  saved,
  onSavedChange,
  onCopyFailed,
}: {
  language: SupportedLanguageCode;
  /** Starts the name of the key file. */
  officeName: string;
  /** Null until the browser has made the key. */
  privateKey: string | null;
  /** The customer has downloaded, copied or shown this key. */
  taken: boolean;
  onTaken: () => void;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
  onCopyFailed: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t } = webTranslatorFor(language);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  async function copy(): Promise<void> {
    if (!privateKey) return;
    try {
      await navigator.clipboard.writeText(privateKey);
      onTaken();
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => {
        setCopied(false);
        copiedTimer.current = null;
      }, 2_000);
    } catch {
      setCopied(false);
      onCopyFailed();
    }
  }

  function download(): void {
    if (!privateKey) return;
    const url = URL.createObjectURL(
      new Blob([privateKey], { type: "application/octet-stream" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${officeName}-isomux-administrator-key`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    onTaken();
  }

  return (
    <div className="server-key-box">
      <div className="key-actions">
        <button
          className="btn-primary key-download"
          type="button"
          onClick={download}
          disabled={!privateKey}
        >
          {t("signup.keyDownload")}
        </button>
        <button
          className="key-copy"
          type="button"
          onClick={() => void copy()}
          disabled={!privateKey}
        >
          {copied ? t("signup.keyCopied") : t("signup.keyCopy")}
        </button>
        <button
          className="key-reveal"
          type="button"
          onClick={() => {
            setRevealed((current) => !current);
            onTaken();
          }}
          disabled={!privateKey}
        >
          {revealed ? t("signup.keyHide") : t("signup.keyReveal")}
        </button>
        <span className="copy-status visually-hidden" aria-live="polite">
          {copied ? t("signup.keyCopied") : ""}
        </span>
      </div>
      {revealed && privateKey && (
        <KeyText label={t("signup.keyLabel")} privateKey={privateKey} />
      )}
      <label className="key-confirm">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => onSavedChange(event.target.checked)}
          disabled={!privateKey || !taken}
          // Without it, Firefox keeps the box active after a reload.
          autoComplete="off"
        />{" "}
        {t("signup.keySaved")}
      </label>
    </div>
  );
}

/**
 * The key, at the height of its text at any width. A text area rather than a
 * <pre>: selecting all of it keeps the final newline, and OpenSSH refuses the
 * key without it.
 */
function KeyText({ label, privateKey }: { label: string; privateKey: string }) {
  const box = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let width = -1;
    function fit(): void {
      // Its own height change also reaches the observer.
      if (!element || element.offsetWidth === width) return;
      width = element.offsetWidth;
      element.style.height = "auto";
      const borders = element.offsetHeight - element.clientHeight;
      element.style.height = `${element.scrollHeight + borders}px`;
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [privateKey]);

  return (
    <textarea
      ref={box}
      className="key-box"
      data-testid="server-administrator-private-key"
      aria-label={label}
      rows={1}
      readOnly
      value={privateKey}
      autoComplete="off"
      spellCheck={false}
    />
  );
}
