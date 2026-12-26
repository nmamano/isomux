// Settings -> You -> Sign-in, and a member's page for an owner: the company
// account that the member signs in with (task ab6183d8). A member connects
// their own: the provider signs them in, they come back here, and only a
// click connects the account that the page names. An owner can disconnect
// anyone's. Nothing shows while the office does not use company sign-in, and
// UserSettingsView does not draw it at all while the feature is hidden.
// Server side: the companyAccount.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  CompanyAccountConfirmReq,
  CompanyAccountRes,
  CompanySignInStartRes,
} from "../../shared/contract-shapes.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { cardStyle } from "./access-shared.tsx";
import { signInAgainHref } from "./CompanyNotice.tsx";
import { Data } from "./Data.tsx";
import { LoadingDots } from "./LoadingDots.tsx";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  filledSecondaryBtn,
  settingsSectionTitle,
} from "./dialog-styles.ts";

// One line and a button: what it holds in most states, so it does not grow or
// shrink when the account arrives.
const BODY = { minHeight: 64 };

export function CompanyAccountSection({
  username,
  isMe,
  viewerIsOwner,
  onOnlyWayIn,
}: {
  username: string;
  isMe: boolean;
  viewerIsOwner: boolean;
  // Whether the account is the member's only way in: it is connected, and
  // company sign-in is on.
  onOnlyWayIn: (only: boolean) => void;
}) {
  const { t, rich, language } = useI18n();
  const path = `/api/users/${encodeURIComponent(username)}/company-account`;
  const [account, setAccount] = useState<CompanyAccountRes | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<string | null>(null);
  const step = useConfirmStep();
  // Then the section keeps its place while it loads. An account that is still
  // connected with the switch off can come late.
  const { sessionContext } = useAppState();
  const inUse = sessionContext?.companySignIn === true;
  const notice = isMe ? sessionContext?.companyNotice : undefined;

  function load() {
    return apiFetch<CompanyAccountRes>("GET", path).then((next) => {
      if (live.current !== path) return;
      setAccount(next);
      onOnlyWayIn(next.connected && next.available);
    });
  }

  useEffect(() => {
    live.current = path;
    load().catch(() => {
      if (live.current === path)
        setError(t("settings.companyAccount.loadFailed"));
    });
    return () => {
      live.current = null;
    };
    // The language alone reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.saveFailed"));
      // An offer can have run out.
      await load().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  const connect = () =>
    run(async () => {
      const { url } = await apiFetch<CompanySignInStartRes>(
        "POST",
        `${path}/connect`,
      );
      window.location.assign(url);
    });
  const confirm = (offer: string) =>
    run(async () => {
      await apiFetch<void>("POST", `${path}/confirm`, {
        offer,
      } satisfies CompanyAccountConfirmReq);
      await load();
    });
  const disconnect = () =>
    run(async () => {
      await apiFetch<void>("DELETE", path);
      await load();
    });

  if (account ? !account.available && !account.connected : !inUse) return null;
  // An account of an earlier provider goes only when the new one is there.
  const earlier = account?.connected === true && account.earlier;
  const offered =
    isMe && (earlier || !account?.connected) ? account?.offered : null;
  const connectButton = isMe && (
    <button
      type="button"
      data-company-account-connect=""
      disabled={busy || !account}
      onClick={() => void connect()}
      style={{ ...cardActionBtn, marginTop: 8 }}
    >
      {t("settings.companyAccount.connect")}
    </button>
  );
  const line = { ...dialogHint, margin: "8px 0 0" };

  return (
    <div data-company-account="" style={{ marginTop: 18, marginBottom: 18 }}>
      <h5 style={settingsSectionTitle}>{t("settings.companyAccount.title")}</h5>
      <div style={BODY}>
        {account?.connected && !offered ? (
          <>
            <p
              style={line}
              data-company-account-state={earlier ? "earlier" : "connected"}
            >
              {rich(
                earlier
                  ? "settings.companyAccount.earlier"
                  : "settings.companyAccount.connected",
                {
                  account: (
                    <Data>
                      {account.email ?? t("settings.companyAccount.noAddress")}
                    </Data>
                  ),
                },
              )}
            </p>
            {notice?.kind === "sign-in-again" && (
              <p style={line}>
                {t("app.companyNotice.signInAgain", {
                  time: formatDateTime(language, notice.at, "monthDayTime"),
                })}{" "}
                <a
                  data-company-account-again=""
                  href={signInAgainHref()}
                  style={{ color: "var(--accent-text)" }}
                >
                  {t("app.companyNotice.again")}
                </a>
              </p>
            )}
            {earlier && connectButton}
            {viewerIsOwner ? (
              <button
                {...step.bind("disconnect")}
                type="button"
                data-company-account-disconnect=""
                disabled={busy}
                onClick={() =>
                  step.confirm("disconnect", () => void disconnect())
                }
                style={{
                  ...filledSecondaryBtn,
                  marginTop: 8,
                  ...(step.armed === "disconnect" ? armedConfirmLook : {}),
                }}
              >
                {t(
                  step.armed === "disconnect"
                    ? "common.confirmQuestion"
                    : "settings.companyAccount.disconnect",
                )}
              </button>
            ) : (
              !earlier && (
                <p style={line}>{t("settings.companyAccount.askOwner")}</p>
              )
            )}
          </>
        ) : offered ? (
          <div style={{ ...cardStyle, marginTop: 10 }} data-company-offer="">
            <p
              style={{ ...dialogHint, margin: 0, color: "var(--text-primary)" }}
            >
              {rich("settings.companyAccount.question", {
                account: (
                  <Data>
                    {[offered.name, offered.email]
                      .filter(Boolean)
                      .join(" · ") || t("settings.companyAccount.noAddress")}
                  </Data>
                ),
                member: <Data>{username}</Data>,
              })}
            </p>
            <p style={line}>{t("settings.companyAccount.onlyWayIn")}</p>
            {offered.losesOwner && (
              <p style={line} data-company-loses-owner="">
                {t("settings.companyAccount.losesOwner")}
              </p>
            )}
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                marginTop: 10,
              }}
            >
              <button
                type="button"
                data-company-offer-connect=""
                disabled={busy}
                onClick={() => void confirm(offered.id)}
                style={cardActionBtn}
              >
                {t("settings.companyAccount.confirm")}
              </button>
              <button
                type="button"
                data-company-offer-cancel=""
                disabled={busy}
                onClick={() =>
                  setAccount((a) => (a ? { ...a, offered: null } : a))
                }
                style={filledSecondaryBtn}
              >
                {t("common.cancel")}
              </button>
            </div>
          </div>
        ) : account || !error ? (
          <div style={{ opacity: account ? 1 : 0.5 }} aria-busy={!account}>
            <p
              style={line}
              data-company-account-state={account ? "none" : "loading"}
            >
              {isMe ? (
                t("settings.companyAccount.hint")
              ) : account ? (
                t("settings.companyAccount.none")
              ) : (
                <LoadingDots />
              )}
            </p>
            {connectButton}
          </div>
        ) : null}
        {error && (
          <p role="status" style={{ ...line, color: "var(--red-text)" }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
