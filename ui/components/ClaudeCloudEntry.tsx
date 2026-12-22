// The Claude cloud route of a scope (task e1aabe70): "Use Amazon Bedrock"
// and "Use Google Vertex AI" on the Claude card, beside "Use an API key".
// Each opens an inline form; a save posts the entry to the scope's cloud
// route. The typed values live only in the form's own DOM nodes: never in
// React state, and closing the form (Save, Cancel, the card going) drops
// them. A set entry shows its cloud with one remove button; a cloud from the
// server's own environment shows with none. The page draws `buttons` in the
// Claude block's row (disabled for a viewer who may not change the entry) and
// `detail` under it; the chat card draws `block`, which gives such a viewer no
// button.
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { apiFetch, ApiError } from "../api.ts";
import type {
  ClaudeCloudEntry as Entry,
  ClaudeCloudName,
  ProviderAccountScope,
  ProviderCloudWire,
} from "../../shared/types.ts";
import { hint } from "./access-shared.tsx";
import { dialogSaveBtn, filledSecondaryBtn } from "./dialog-styles.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "./Data.tsx";
import type { MemberSignIns } from "./ProviderSignInCard.tsx";

// Product names: never translated.
const CLOUD_NAME: Record<ClaudeCloudName, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
};

type Kind = Entry["credential"]["kind"];

const KINDS: Record<ClaudeCloudName, readonly Kind[]> = {
  bedrock: ["bedrock_api_key", "access_key", "machine"],
  vertex: ["service_account", "machine"],
};

const fieldStyle = { display: "block", width: "100%", marginTop: 4 } as const;
const labelStyle = { display: "block", fontSize: 12, marginBottom: 8 } as const;

export function useClaudeCloudEntry({
  scope,
  cloud,
  cloudVariable,
  canAct,
  routes,
  member,
}: {
  scope: ProviderAccountScope;
  cloud?: ProviderCloudWire;
  cloudVariable?: string;
  canAct: boolean;
  routes: string;
  member?: MemberSignIns;
}): {
  // `live` false: held buttons, with nothing to act on.
  buttons: (live: boolean) => ReactNode;
  detail: ReactNode;
  block: ReactNode;
} {
  const { t, rich } = useI18n();
  const [open, setOpen] = useState<ClaudeCloudName | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const reread = () => member?.reread() ?? Promise.resolve();

  function close() {
    setOpen(null);
    setKind(null);
    setError(null);
  }

  function value(field: string): string {
    const input = form.current?.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >(`[data-claude-cloud-field="${field}"]`);
    return input?.value.trim() ?? "";
  }

  // The entry the form says: only the fields of the chosen credential.
  function entry(name: ClaudeCloudName, chosen: Kind): Entry {
    const region = value("region");
    const credential: Entry["credential"] =
      chosen === "bedrock_api_key"
        ? { kind: chosen, apiKey: value("apiKey") }
        : chosen === "access_key"
          ? {
              kind: chosen,
              accessKeyId: value("accessKeyId"),
              secretAccessKey: value("secretAccessKey"),
            }
          : chosen === "service_account"
            ? { kind: chosen, json: value("json") }
            : { kind: "machine" };
    return name === "bedrock"
      ? ({ cloud: name, region, credential } as Entry)
      : ({
          cloud: name,
          projectId: value("projectId"),
          region,
          credential,
        } as Entry);
  }

  async function save() {
    if (!open) return;
    const chosen = kind ?? KINDS[open][0];
    setBusy(true);
    setError(null);
    try {
      await apiFetch("POST", `${routes}/claude/cloud`, {
        ...(member ? {} : { scope }),
        entry: entry(open, chosen),
      });
      close();
      await reread();
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.code === "invalid_cloud_entry"
          ? t(
              open === "bedrock"
                ? "settings.signIn.cloudInvalidBedrock"
                : "settings.signIn.cloudInvalidVertex",
            )
          : t("settings.signIn.cloudSaveFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `${routes}/claude/cloud/remove`,
        member ? {} : { scope },
      );
      await reread();
    } catch {
      setError(t("settings.signIn.cloudRemoveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const errorLine = error && (
    <p
      role="alert"
      data-claude-cloud-error
      style={{ color: "var(--red-text)", fontSize: 12, margin: "8px 0 0" }}
    >
      {error}
    </p>
  );

  const variableHint = cloudVariable && (
    <p data-claude-cloud-variable style={{ ...hint, margin: "8px 0 0" }}>
      {rich("settings.signIn.cloudVariable", {
        name: cloudVariable,
        code: (chunk) => <Data>{chunk}</Data>,
      })}
    </p>
  );

  if (cloud) {
    const name = CLOUD_NAME[cloud.name];
    const line =
      cloud.from === "server" || !cloud.region
        ? t("settings.signIn.cloudServer", { cloud: name })
        : scope === "office"
          ? t("settings.signIn.cloudOffice", {
              cloud: name,
              region: cloud.region,
            })
          : member
            ? t("settings.signIn.cloudMember", {
                member: member.username,
                cloud: name,
                region: cloud.region,
              })
            : t("settings.signIn.cloudPersonal", {
                cloud: name,
                region: cloud.region,
              });
    const stateLine = (margin: CSSProperties["margin"]) => (
      <p data-claude-cloud-state={cloud.name} style={{ ...hint, margin }}>
        {line}
      </p>
    );
    const removeButton = (live: boolean, style?: CSSProperties) =>
      cloud.from === "entry" && (
        <button
          data-claude-cloud-remove={live && canAct ? "" : undefined}
          style={{ ...filledSecondaryBtn, color: "var(--red-text)", ...style }}
          onClick={live && canAct ? () => void remove() : undefined}
          disabled={!canAct || busy}
        >
          {t(
            cloud.name === "bedrock"
              ? "settings.signIn.cloudRemoveBedrock"
              : "settings.signIn.cloudRemoveVertex",
          )}
        </button>
      );
    return {
      buttons: removeButton,
      detail: (
        <>
          {stateLine("8px 0 0")}
          {variableHint}
          {errorLine}
        </>
      ),
      block: (
        <div style={{ margin: "12px 0" }}>
          {stateLine(0)}
          {canAct && removeButton(true, { marginTop: 8 })}
          {variableHint}
          {errorLine}
        </div>
      ),
    };
  }

  const showForm = open !== null && canAct;
  const buttons = (live: boolean) =>
    (["bedrock", "vertex"] as const).map((name) => {
      const usable = live && canAct && !showForm;
      return (
        <button
          key={name}
          data-claude-cloud-open={usable ? name : undefined}
          style={filledSecondaryBtn}
          onClick={
            usable
              ? () => {
                  setOpen(name);
                  setKind(null);
                  setError(null);
                }
              : undefined
          }
          disabled={!canAct || showForm}
        >
          {t(
            name === "bedrock"
              ? "settings.signIn.cloudUseBedrock"
              : "settings.signIn.cloudUseVertex",
          )}
        </button>
      );
    });
  if (!showForm)
    return {
      buttons,
      detail: variableHint,
      block: canAct ? (
        <div style={{ margin: "12px 0" }}>
          {variableHint}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {buttons(true)}
          </div>
        </div>
      ) : (
        variableHint
      ),
    };
  const chosen = kind ?? KINDS[open][0];
  const kindLabel: Record<Kind, string> = {
    bedrock_api_key: t("settings.signIn.cloudBedrockApiKey"),
    access_key: t("settings.signIn.cloudAccessKey"),
    service_account: t("settings.signIn.cloudServiceAccount"),
    machine: t(
      open === "bedrock"
        ? "settings.signIn.cloudMachineAws"
        : "settings.signIn.cloudMachineGoogle",
    ),
  };
  const secretInput = (field: string) => (
    <input
      data-claude-cloud-field={field}
      type="password"
      autoComplete="new-password"
      spellCheck={false}
      style={fieldStyle}
    />
  );
  const formBlock = (
    <div ref={form} data-claude-cloud-form style={{ margin: "12px 0" }}>
      {variableHint}
      {open === "vertex" && (
        <label style={labelStyle}>
          {t("settings.signIn.cloudProjectId")}
          <input
            data-claude-cloud-field="projectId"
            spellCheck={false}
            autoFocus
            style={fieldStyle}
          />
        </label>
      )}
      <label style={labelStyle}>
        {t("settings.signIn.cloudRegion")}
        <input
          data-claude-cloud-field="region"
          spellCheck={false}
          autoFocus={open === "bedrock"}
          defaultValue={open === "vertex" ? "global" : ""}
          placeholder={open === "bedrock" ? "us-west-2" : undefined}
          style={fieldStyle}
        />
      </label>
      <fieldset style={{ border: "none", margin: "0 0 8px", padding: 0 }}>
        <legend style={{ fontSize: 12, marginBottom: 4, padding: 0 }}>
          {t("settings.signIn.cloudCredentials")}
        </legend>
        {KINDS[open].map((option) => (
          <label
            key={option}
            style={{ display: "flex", gap: 6, fontSize: 12, marginBottom: 4 }}
          >
            <input
              type="radio"
              name={`claude-cloud-${scope}`}
              data-claude-cloud-credential={option}
              checked={chosen === option}
              onChange={() => setKind(option)}
            />
            {kindLabel[option]}
          </label>
        ))}
      </fieldset>
      {chosen === "bedrock_api_key" && (
        <label style={labelStyle}>
          {t("settings.signIn.cloudBedrockApiKey")}
          {secretInput("apiKey")}
        </label>
      )}
      {chosen === "access_key" && (
        <>
          <label style={labelStyle}>
            {t("settings.signIn.cloudAccessKeyId")}
            <input
              data-claude-cloud-field="accessKeyId"
              spellCheck={false}
              autoComplete="off"
              style={fieldStyle}
            />
          </label>
          <label style={labelStyle}>
            {t("settings.signIn.cloudSecretAccessKey")}
            {secretInput("secretAccessKey")}
          </label>
        </>
      )}
      {chosen === "service_account" && (
        <label style={labelStyle}>
          {t("settings.signIn.cloudServiceAccountJson")}
          <textarea
            data-claude-cloud-field="json"
            spellCheck={false}
            autoComplete="off"
            rows={4}
            style={{ ...fieldStyle, fontFamily: "monospace", fontSize: 11 }}
          />
        </label>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          data-claude-cloud-save
          style={dialogSaveBtn}
          onClick={() => void save()}
          disabled={busy}
        >
          {t("common.save")}
        </button>
        <button
          data-claude-cloud-cancel
          style={filledSecondaryBtn}
          onClick={close}
          disabled={busy}
        >
          {t("common.cancel")}
        </button>
      </div>
      {errorLine}
    </div>
  );
  return { buttons, detail: formBlock, block: formBlock };
}
