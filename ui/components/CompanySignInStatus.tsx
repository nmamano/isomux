// What the card of company sign-in (CompanySignInCard) says about the switch
// and the checks: the question before it goes off, who is on hold when it goes
// on, and what fails while it is on.

import { useState } from "react";
import type {
  CompanyCheckFailure,
  CompanyFailingWire,
  CompanyOnHoldWire,
  CompanySignInReason,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { SECRET_ENDS_SOON_MS } from "../../shared/company-sign-in.ts";
import { formatDateTime, formatDay } from "../../shared/i18n/time.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { cardStyle, codeStyle, hint } from "./access-shared.tsx";
import { Data } from "./Data.tsx";
import { filledDangerBtn, filledSecondaryBtn } from "./dialog-styles.ts";

// Of a test, and of a check.
export const REASON_KEYS = {
  unreachable: "settings.companySignIn.reason.unreachable",
  bad_issuer: "settings.companySignIn.reason.badIssuer",
  bad_client: "settings.companySignIn.reason.badClient",
  not_assigned: "settings.companySignIn.reason.notAssigned",
  no_refresh_token: "settings.companySignIn.reason.noRefreshToken",
  refresh_failed: "settings.companySignIn.reason.refreshFailed",
  groups_differ: "settings.companySignIn.reason.groupsDiffer",
  too_many_groups: "settings.companySignIn.reason.tooManyGroups",
  wrong_domain: "settings.companySignIn.reason.wrongDomain",
  bad_token: "settings.companySignIn.reason.badToken",
  provider_error: "settings.companySignIn.reason.providerError",
} as const satisfies Record<CompanySignInReason, string>;
// A test speaks of the owner's own account; a check is about a member.
const FAILING_KEYS = {
  ...REASON_KEYS,
  too_many_groups: "settings.companySignIn.failing.tooManyGroups",
  wrong_domain: "settings.companySignIn.failing.wrongDomain",
  other_account: "settings.companySignIn.failing.otherAccount",
  no_provider: "settings.companySignIn.failing.noProvider",
  earlier_client: "settings.companySignIn.failing.earlierClient",
} as const satisfies Record<CompanyCheckFailure, string>;

const lineStyle = { ...hint, margin: "4px 0 0" };
const boxStyle = {
  ...cardStyle,
  marginTop: 10,
  background: "var(--bg-base)",
};

export function ProviderDetail({ detail }: { detail: string | null }) {
  const { t } = useI18n();
  if (!detail) return null;
  return (
    <details style={{ marginTop: 6 }}>
      <summary style={{ ...hint, cursor: "pointer" }}>
        {t("settings.osUser.failedDetails")}
      </summary>
      <p style={{ ...codeStyle, margin: "4px 0 0" }} {...noTranslate()}>
        {detail}
      </p>
    </details>
  );
}

export function CompanyOffQuestion({
  onHold,
  onlyCompany,
  busy,
  onConfirm,
  onCancel,
}: {
  onHold: CompanyOnHoldWire;
  // "Only company accounts" is on, and goes off too.
  onlyCompany: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t, tn } = useI18n();
  return (
    <div role="group" data-company-off-ask="" style={boxStyle}>
      <p style={{ ...hint, margin: 0 }}>{t("settings.companySignIn.offAsk")}</p>
      {onHold.members > 0 && (
        <p style={lineStyle}>
          {tn("settings.companySignIn.offHold", onHold.members)}
        </p>
      )}
      {onlyCompany && (
        <p style={lineStyle} data-company-off-only="">
          {t("settings.companySignIn.offOnly")}
        </p>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
        <button
          type="button"
          data-company-off-confirm=""
          disabled={busy}
          onClick={onConfirm}
          style={filledDangerBtn}
        >
          {t("settings.companySignIn.offConfirm")}
        </button>
        <button
          type="button"
          data-company-off-cancel=""
          disabled={busy}
          onClick={onCancel}
          style={filledSecondaryBtn}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

export function CompanyOnHoldNote({ onHold }: { onHold: CompanyOnHoldWire }) {
  const { t, tn } = useI18n();
  const { members, signInAgain, you } = onHold;
  if (members === 0) return null;
  const checked = members - signInAgain;
  const parts = [
    checked > 0 && tn("settings.companySignIn.onHold", checked),
    you === "check" && t("settings.companySignIn.onHoldYou"),
    signInAgain > 0 && tn("settings.companySignIn.onHoldSignIn", signInAgain),
    you === "sign-in" && t("settings.companySignIn.onHoldYou"),
  ].filter((part) => typeof part === "string");
  return (
    <p style={hint} data-company-on-hold="">
      {parts.join(" ")}
    </p>
  );
}

// The owner whom the owners group does not name, and whom the office keeps.
export function CompanyKeptOwnerNote({ member }: { member: string }) {
  const { rich } = useI18n();
  return (
    <p style={{ ...hint, marginTop: 10 }} data-company-kept-owner="">
      {rich("settings.companySignIn.access.keptOwner", {
        member: <Data>{member}</Data>,
      })}
    </p>
  );
}

// From 30 days before the day on which the client secret ends. Only for the live
// provider while the switch is on.
export function CompanySecretNote({ state }: { state: CompanySignInWire }) {
  const { t, language } = useI18n();
  const [now] = useState(() => Date.now());
  const day = state.live && state.enabled && state.provider?.secretEndsOn;
  if (!day) return null;
  const left = Date.parse(day) - now;
  if (left > SECRET_ENDS_SOON_MS) return null;
  const over = left <= 0;
  return (
    <p style={hint} data-company-secret-ends={over ? "over" : "soon"}>
      {t(
        over
          ? "settings.companySignIn.secretEndsOver"
          : "settings.companySignIn.secretEndsSoon",
        { day: formatDay(language, day) },
      )}
    </p>
  );
}

// What the saved values change for the members when they go live.
export function CompanyNewClientNote({ state }: { state: CompanySignInWire }) {
  const { t } = useI18n();
  const { provider, draft, enabled, onHold } = state;
  if (!provider || !draft) return null;
  const issuer = draft.issuer !== provider.issuer;
  if (!issuer && draft.clientId === provider.clientId) return null;
  // While it is off, CompanyOnHoldNote says how many must sign in at once.
  const client = enabled || onHold.signInAgain === 0;
  if (!client && !issuer) return null;
  return (
    <p style={hint} data-company-new-client={issuer ? "issuer" : "client"}>
      {[
        issuer && t("settings.companySignIn.newIssuer"),
        client && t("settings.companySignIn.newClient"),
      ]
        .filter((part) => typeof part === "string")
        .join(" ")}
    </p>
  );
}

export function CompanyFailingNote({
  failing,
}: {
  failing: CompanyFailingWire;
}) {
  const { t, tn, language } = useI18n();
  const at = (time: number) => formatDateTime(language, time, "monthDayTime");
  const { members, since, pausesAt } = failing;
  return (
    <div role="status" data-company-failing={failing.reason} style={boxStyle}>
      <p
        style={{
          ...hint,
          margin: 0,
          fontWeight: 600,
          color: "var(--red-text)",
        }}
      >
        {tn("settings.companySignIn.failing.members", members, {
          since: at(since),
        })}
      </p>
      <p style={lineStyle}>{t(FAILING_KEYS[failing.reason])}</p>
      {pausesAt !== null && (
        <p style={lineStyle}>
          {tn("settings.companySignIn.failing.until", members, {
            time: at(pausesAt),
          })}
        </p>
      )}
      <ProviderDetail detail={failing.detail} />
    </div>
  );
}
