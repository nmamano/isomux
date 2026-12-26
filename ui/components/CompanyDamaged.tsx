// In place of the card of company sign-in while the office cannot read its
// files: what is lost, and Start with empty records, with a second click.
//
// Selectors for tests: [data-company-damaged]; in it [data-company-lost] for
// each file ("records", "settings"), and [data-company-start-empty], with
// data-confirm after the first click. [data-company-removed-return]: only when
// the records are lost.

import { useState } from "react";
import type {
  CompanyDamageWire,
  CompanySignInWire,
  CompanyStartEmptyReq,
} from "../../shared/contract-shapes.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { hint } from "./access-shared.tsx";
import { armedConfirmLook, filledSecondaryBtn } from "./dialog-styles.ts";

const FILES = { records: "links.json", settings: "settings.json" } as const;

export function CompanyDamaged({
  damage,
  onStarted,
  onChanged,
}: {
  damage: CompanyDamageWire;
  // The office's answer: the card shows again.
  onStarted: (now: CompanySignInWire) => void;
  // It is not that damage any more: the card loads again.
  onChanged: () => void;
}): React.ReactElement {
  const { t, rich } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = useConfirmStep();
  const lost = (["records", "settings"] as const).filter((f) => damage[f]);
  const armed = step.armed === "start";

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const body: CompanyStartEmptyReq = Object.fromEntries(
        lost.map((file) => [file, true]),
      );
      onStarted(
        await apiFetch<CompanySignInWire>(
          "POST",
          "/api/company-sign-in/start-empty",
          body,
        ),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "changed") onChanged();
      else setError(e instanceof ApiError ? e.message : t("common.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const files = lost.map((file, i) => (
    <span key={file}>
      {i > 0 && ", "}
      <code {...noTranslate()} style={{ whiteSpace: "nowrap" }}>
        company-sign-in/{FILES[file]}
      </code>
    </span>
  ));
  const line = { ...hint, margin: "8px 0 0" };
  return (
    <div data-company-damaged="">
      <p style={{ ...line, color: "var(--red-text)" }}>
        {rich("settings.companySignIn.damaged.hint", { files: <>{files}</> })}
      </p>
      <p style={line}>{t("settings.companySignIn.damaged.noBackup")}</p>
      <ul style={{ ...hint, margin: "4px 0 0", paddingLeft: 18 }}>
        {lost.map((file) => (
          <li key={file} data-company-lost={file} style={{ marginTop: 4 }}>
            {t(`settings.companySignIn.damaged.${file}`)}
          </li>
        ))}
      </ul>
      {damage.records && (
        <p data-company-removed-return="" style={line}>
          {t("settings.companySignIn.damaged.removedReturn")}
        </p>
      )}
      {!damage.records && (
        <p style={line}>{t("settings.companySignIn.damaged.accountsStay")}</p>
      )}
      <button
        type="button"
        data-company-start-empty=""
        {...(armed ? { "data-confirm": "" } : {})}
        {...step.bind("start")}
        disabled={busy}
        onClick={() => step.confirm("start", () => void start())}
        style={{
          ...filledSecondaryBtn,
          marginTop: 10,
          ...(armed ? armedConfirmLook : {}),
        }}
      >
        {t(
          armed
            ? "common.confirmQuestion"
            : "settings.companySignIn.damaged.start",
        )}
      </button>
      {error && (
        <p role="status" style={{ ...line, color: "var(--red-text)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
