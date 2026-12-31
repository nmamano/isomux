// The Claude cloud route of a scope (task e1aabe70): "Use Amazon Bedrock"
// and "Use Google Vertex AI" on the Claude card, beside "Use an API key".
// Each opens an inline form; a save posts the entry to the scope's cloud
// route. The typed values live only in the form's own DOM nodes: never in
// React state, and closing the form (Save, Cancel, the card going) drops
// them. A set entry shows its cloud with one remove button; a cloud from the
// server's own environment shows with none. The page draws `buttons` in the
// Claude block's row: always the same two, disabled when they do not apply or
// the viewer may not change the entry. It draws `detail` under them, and says
// `state` and `variable` in the row's tip. The chat card draws `block`, which
// gives such a viewer no button.
import { useRef, useState, type ReactNode } from "react";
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
import { ConfirmRemoveButton, PairLabel } from "./provider-row.tsx";
import type { MemberSignIns } from "./ProviderSignInCard.tsx";

// Product names: never translated.
export const CLOUD_NAME: Record<ClaudeCloudName, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
};

const USE_LABEL = {
  bedrock: "settings.signIn.cloudUseBedrock",
  vertex: "settings.signIn.cloudUseVertex",
} as const satisfies Record<ClaudeCloudName, string>;
const REMOVE_LABEL = {
  bedrock: "settings.signIn.cloudRemoveBedrock",
  vertex: "settings.signIn.cloudRemoveVertex",
} as const satisfies Record<ClaudeCloudName, string>;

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
  // The set entry's sentence.
  state: ReactNode;
  // The variable that no longer chooses a cloud.
  variable: ReactNode;
  // The open form, or why a remove failed.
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

  function openForm(name: ClaudeCloudName) {
    setOpen(name);
    setKind(null);
    setError(null);
  }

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

  const variable =
    cloudVariable &&
    rich("settings.signIn.cloudVariable", {
      name: cloudVariable,
      code: (chunk) => <Data>{chunk}</Data>,
    });
  const variableHint = variable && (
    <p data-claude-cloud-variable style={{ ...hint, margin: "8px 0 0" }}>
      {variable}
    </p>
  );

  const showForm = open !== null && canAct && !cloud;
  // The page's two buttons: Remove on the cloud of a set entry, else Use. A
  // cloud that is set holds the other one.
  const buttons = (live: boolean) =>
    (["bedrock", "vertex"] as const).map((name) => {
      const set = cloud?.name === name && cloud.from === "entry";
      const usable = live && canAct && (set || (!cloud && !showForm));
      const use = t(USE_LABEL[name]);
      const removal = t(REMOVE_LABEL[name]);
      if (usable && set)
        return (
          <ConfirmRemoveButton
            key={name}
            data-claude-cloud-remove=""
            label={removal}
            others={[use]}
            onRemove={() => void remove()}
            disabled={busy}
          />
        );
      return (
        <button
          key={name}
          data-claude-cloud-open={usable ? name : undefined}
          style={{
            ...filledSecondaryBtn,
            ...(set ? { color: "var(--red-text)" } : null),
          }}
          onClick={usable ? () => openForm(name) : undefined}
          disabled={!canAct || (set ? busy : cloud !== undefined || showForm)}
        >
          <PairLabel
            now={set ? removal : use}
            others={[set ? use : removal, t("common.confirmQuestion")]}
          />
        </button>
      );
    });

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
    return {
      buttons,
      state: line,
      variable,
      detail: errorLine,
      block: (
        <div style={{ margin: "12px 0" }}>
          <p
            data-claude-cloud-state={cloud.name}
            style={{ ...hint, margin: 0 }}
          >
            {line}
          </p>
          {canAct && cloud.from === "entry" && (
            <ConfirmRemoveButton
              key={cloud.name}
              data-claude-cloud-remove=""
              label={t(REMOVE_LABEL[cloud.name])}
              onRemove={() => void remove()}
              disabled={busy}
              style={{ marginTop: 8 }}
            />
          )}
          {variableHint}
          {errorLine}
        </div>
      ),
    };
  }

  if (!showForm)
    return {
      buttons,
      state: null,
      variable,
      detail: null,
      block: canAct ? (
        <div style={{ margin: "12px 0" }}>
          {variableHint}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(["bedrock", "vertex"] as const).map((name) => (
              <button
                key={name}
                data-claude-cloud-open={name}
                style={filledSecondaryBtn}
                onClick={() => openForm(name)}
              >
                {t(USE_LABEL[name])}
              </button>
            ))}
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
  const formBlock = (note: ReactNode) => (
    <div ref={form} data-claude-cloud-form style={{ margin: "12px 0" }}>
      {note}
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
  return {
    buttons,
    state: null,
    variable,
    detail: formBlock(null),
    block: formBlock(variableHint),
  };
}
