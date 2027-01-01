// Settings > You > Notifications > Pages > Also to Discord: the webhook that a
// member's pages also go to, the user to mention and a test send. Server side:
// server/pager-settings.ts and server/pager-delivery.ts.
//
// The webhook URL is a credential: the server only ever returns its masked
// form, so the field starts empty and a typed URL replaces the saved one.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "./Data.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  PagerSettingsReq,
  PagerSettingsRes,
  PagerTestRes,
} from "../../shared/contract-shapes.ts";
import type { PagerDeliveryFailure } from "../../shared/types.ts";
import type { MessageKey } from "../../shared/i18n/en.ts";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  disabledFieldLook,
} from "./dialog-styles.ts";
import { HelpTip } from "../integrations/kit.tsx";
import { MaskedInput } from "./MaskedInput.tsx";

// A delivery failure class, in words.
const FAILURE_KEYS = {
  no_webhook: "pager.failure.noWebhook",
  http_4xx: "pager.failure.http4xx",
  http_5xx: "pager.failure.http5xx",
  rate_limited: "pager.failure.rateLimited",
  network: "pager.failure.network",
} as const satisfies Record<PagerDeliveryFailure, MessageKey>;

export function DiscordPagesForm({
  path,
  saved,
  onSaved,
  writes,
  member,
}: {
  // Of the member's pager settings.
  path: string;
  saved: PagerSettingsRes;
  onSaved: (next: PagerSettingsRes) => void;
  // A pack at pager read shows the values, not their changes.
  writes: boolean;
  // The member's name when an owner sets another member's.
  member?: string;
}) {
  const { t, rich } = useI18n();
  const [url, setUrl] = useState("");
  const [userId, setUserId] = useState(saved.discordUserId ?? "");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  // The server returns only the masked URL, so a removed webhook comes back
  // only from Discord: Remove asks first.
  const removeStep = useConfirmStep();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const change: PagerSettingsReq = {};
  if (url.trim() !== "") change.webhookUrl = url.trim();
  if (userId.trim() !== (saved.discordUserId ?? ""))
    change.discordUserId = userId.trim() === "" ? null : userId.trim();
  const dirty = Object.keys(change).length > 0;

  async function run(work: () => Promise<{ ok: boolean; text: string }>) {
    setBusy(true);
    setStatus(null);
    try {
      const result = await work();
      if (mounted.current) setStatus(result);
    } catch (e) {
      if (mounted.current)
        setStatus({
          ok: false,
          text: e instanceof ApiError ? e.message : t("common.saveFailed"),
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const save = (body: PagerSettingsReq) =>
    run(async () => {
      const next = await apiFetch<PagerSettingsRes>("PATCH", path, body);
      onSaved(next);
      if (mounted.current) {
        setUrl("");
        setUserId(next.discordUserId ?? "");
      }
      return { ok: true, text: t("pager.settings.saved") };
    });

  const test = () =>
    run(async () => {
      const res = await apiFetch<PagerTestRes>("POST", `${path}/test`);
      return res.delivered
        ? { ok: true, text: t("pager.settings.testSent") }
        : {
            ok: false,
            text: t("pager.settings.testFailed", {
              reason: t(FAILURE_KEYS[res.failure]),
            }),
          };
    });

  const fieldLook = {
    ...dialogInput,
    ...(writes ? null : disabledFieldLook),
  };
  return (
    <div style={{ marginTop: 12 }}>
      <label style={dialogLabel} htmlFor="pager-webhook">
        {t("pager.settings.webhook")}
        <HelpTip text={t("pager.settings.webhookHint")} />
      </label>
      <MaskedInput
        id="pager-webhook"
        data-testid="pager-webhook"
        value={url}
        disabled={!writes}
        placeholder={writes ? "https://discord.com/api/webhooks/…" : undefined}
        onChange={(e) => {
          setUrl(e.target.value);
          setStatus(null);
        }}
        style={fieldLook}
      />
      {saved.webhookUrlMasked === null ? (
        <p
          style={{ ...dialogHint, margin: "6px 0 0" }}
          data-testid="pager-webhook-current"
        >
          {t("pager.settings.webhookNone")}
        </p>
      ) : (
        <div data-testid="pager-webhook-current" style={currentRow}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: "var(--green-text)",
            }}
          >
            {t("pager.settings.webhookSaved")}
          </span>
          <code style={maskedUrl}>{saved.webhookUrlMasked}</code>
          {writes && (
            <button
              data-testid="pager-webhook-remove"
              {...removeStep.bind("webhook")}
              onClick={() =>
                removeStep.confirm(
                  "webhook",
                  () => void save({ webhookUrl: null }),
                )
              }
              disabled={busy}
              style={{
                ...cardActionBtn,
                ...(removeStep.armed === "webhook" ? armedConfirmLook : null),
              }}
            >
              {t(
                removeStep.armed === "webhook"
                  ? "common.confirmQuestion"
                  : "pager.settings.webhookRemove",
              )}
            </button>
          )}
        </div>
      )}

      <label style={{ ...dialogLabel, marginTop: 16 }} htmlFor="pager-user-id">
        {t("pager.settings.userId")}
        <HelpTip
          text={
            member
              ? rich("pager.settings.userIdHintTheirs", {
                  member: <Data>{member}</Data>,
                })
              : `${t("pager.settings.userIdHint")} ${t("pager.settings.phoneHint")}`
          }
        />
      </label>
      <input
        id="pager-user-id"
        data-testid="pager-user-id"
        inputMode="numeric"
        autoComplete="off"
        value={userId}
        disabled={!writes}
        onChange={(e) => {
          setUserId(e.target.value);
          setStatus(null);
        }}
        style={fieldLook}
      />

      {writes && (
        <div style={{ ...currentRow, gap: 10, marginTop: 14 }}>
          <button
            data-testid="pager-save"
            onClick={() => void save(change)}
            disabled={busy || !dirty}
            style={dialogSaveBtn}
          >
            {busy ? t("common.saving") : t("common.save")}
          </button>
          <button
            data-testid="pager-test"
            onClick={() => void test()}
            disabled={busy || dirty || !saved.webhookUrlMasked}
            style={cardActionBtn}
          >
            {t("pager.settings.test")}
          </button>
          {status && (
            <span
              role="status"
              data-testid="pager-status"
              data-ok={status.ok}
              style={{
                fontSize: 11,
                color: status.ok ? "var(--text-muted)" : "var(--red-text)",
              }}
            >
              {status.text}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const currentRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 8,
  marginTop: 8,
};

const maskedUrl: React.CSSProperties = {
  fontSize: 11,
  padding: "2px 6px",
  borderRadius: 4,
  background: "var(--bg-code)",
  color: "var(--text-secondary)",
  wordBreak: "break-all",
};
