import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import type {
  ApiTokenListRes,
  ApiTokenWire,
} from "../../shared/contract-shapes.ts";
import {
  getApiTokensHeldCount,
  setApiTokensHeldCount,
} from "../device-settings.ts";
import { useI18n } from "../i18n.tsx";
import {
  ApiTokenCards,
  HeldApiTokenCards,
  useMemberRooms,
} from "./ApiTokensPane.tsx";
import { settingsSectionTitle } from "./dialog-styles.ts";

const sectionHintStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--text-muted)",
  margin: "6px 0 0",
  lineHeight: 1.4,
};

// An office owner's view of one member's API tokens. Revoke has the effect of
// the member's own revoke. Keyed on the username at the call site, like
// MemberVariableNames.
export function MemberApiTokens({ username }: { username: string }) {
  // The owner reaches every room, so their rooms name any token room.
  const rooms = useMemberRooms();
  const { t } = useI18n();
  const [tokens, setTokens] = useState<ApiTokenWire[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/users/${encodeURIComponent(username)}/api-tokens`;
  const [heldCount] = useState(() => getApiTokensHeldCount(username));

  // The shape the next visit holds while the list loads.
  useEffect(() => {
    if (tokens) setApiTokensHeldCount(username, tokens.length);
  }, [username, tokens]);

  useEffect(() => {
    let live = true;
    apiFetch<ApiTokenListRes>("GET", path)
      .then((res) => {
        if (!live) return;
        // A body without the array is a broken read, not an empty list.
        if (Array.isArray(res.apiTokens)) setTokens(res.apiTokens);
        else setError(t("settings.apiTokens.loadFailed"));
      })
      .catch(() => {
        if (live) setError(t("settings.apiTokens.loadFailed"));
      });
    return () => {
      live = false;
    };
    // The catalog only words the error; a language change is no reason to
    // refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  function revoke(id: string) {
    setError(null);
    apiFetch<void>("DELETE", `${path}/${encodeURIComponent(id)}`)
      .then(() =>
        setTokens(
          (current) => current?.filter((token) => token.id !== id) ?? null,
        ),
      )
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? err.message
            : t("settings.apiTokens.revokeFailed"),
        ),
      );
  }

  return (
    <>
      <h5 style={settingsSectionTitle}>
        {t("settings.memberApiTokens.title")}
      </h5>
      <p style={sectionHintStyle}>{t("settings.memberApiTokens.hint")}</p>
      {error && (
        <p style={{ ...sectionHintStyle, color: "var(--red-text)" }}>{error}</p>
      )}
      {tokens === null ? (
        !error &&
        (heldCount === 0 ? (
          <p style={sectionHintStyle}>{t("common.loading")}</p>
        ) : (
          <div style={{ marginTop: 10 }} aria-busy>
            <HeldApiTokenCards count={heldCount} />
          </div>
        ))
      ) : tokens.length === 0 ? (
        <p style={sectionHintStyle}>{t("settings.apiTokens.empty")}</p>
      ) : (
        <div style={{ marginTop: 10 }}>
          <ApiTokenCards tokens={tokens} onRevoke={revoke} rooms={rooms} />
        </div>
      )}
    </>
  );
}
