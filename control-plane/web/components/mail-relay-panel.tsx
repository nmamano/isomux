"use client";

// The office page's mail relay key (task 3be8a01f part 6): the account owner
// makes a key, shown once, and pastes it in the office under Settings ->
// Office -> Mail. A new key stops the one before, so the panel asks first, as
// the Enterprise page does before a new secret. Server side: POST
// /api/mail-relay-key.

import { useState } from "react";
import type { WebTranslator } from "../lib/i18n/rich";

export function MailRelayPanel({
  i18n,
  instanceId,
}: {
  i18n: WebTranslator;
  instanceId: string;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch("/api/mail-relay-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceId }),
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        key?: unknown;
      };
      if (res.ok && typeof data.key === "string") {
        setKey(data.key);
        setShown(false);
        setCopied(false);
        setAsking(false);
      } else setProblem(i18n.t("office.mailRelay.failed"));
    } catch {
      setProblem(i18n.t("office.mailRelay.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
    } catch {
      // A failed copy keeps the key masked: the owner may share the screen.
      setShown(false);
    }
  }

  return (
    <section className="card" data-testid="mail-relay">
      <h2>{i18n.t("office.mailRelay.heading")}</h2>
      <p className="note">{i18n.t("office.mailRelay.lead")}</p>
      {key && (
        <>
          <p>
            <output className="mono" data-mail-relay-key="">
              {shown ? key : "•".repeat(24)}
            </output>
          </p>
          <p>
            <button type="button" onClick={() => setShown(!shown)}>
              {shown
                ? i18n.t("enterprise.secret.hide")
                : i18n.t("enterprise.secret.show")}
            </button>{" "}
            <button type="button" onClick={() => void copy()}>
              {copied
                ? i18n.t("enterprise.secret.copied")
                : i18n.t("enterprise.secret.copy")}
            </button>
          </p>
          <p className="note" role="status">
            {i18n.t("office.mailRelay.once")}
          </p>
        </>
      )}
      {!asking && (
        <p className="action">
          <button
            type="button"
            data-mail-relay-make=""
            onClick={() => setAsking(true)}
          >
            {i18n.t("office.mailRelay.make")}
          </button>
        </p>
      )}
      {asking && (
        <div
          className="callout callout-danger"
          data-testid="mail-relay-confirm"
        >
          <p>{i18n.t("office.mailRelay.confirmWarning")}</p>
          <button
            type="button"
            data-mail-relay-confirm=""
            disabled={busy}
            onClick={() => void make()}
          >
            {i18n.t("office.mailRelay.confirm")}
          </button>{" "}
          <button
            type="button"
            data-mail-relay-cancel=""
            disabled={busy}
            onClick={() => {
              setAsking(false);
              setProblem(null);
            }}
          >
            {i18n.t("enterprise.seats.cancel")}
          </button>
        </div>
      )}
      {problem && (
        <p className="callout callout-danger" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
