// The model fields of the agent form (EditAgentDialog).

import {
  type AgentBackendType,
  type AgentInfo,
  type BackendModelWire,
  type CodexSandboxMode,
  type EffortLevel,
  MODEL_FAMILIES,
  DEFAULT_EFFORT,
  familyPickerLabel,
  CODEX_MODELS,
  claudeFamilySupportsMaxEffort,
  claudeFamilySupportsAutoPermission,
  claudePermissionModeFor,
  familyDisplayLabel,
  selectSupportedEffort,
} from "../../shared/types.ts";
import { DialogSelect } from "./ChevronSelect.tsx";
import { useI18n } from "../i18n.tsx";
import { effortLabel } from "../effort-label.ts";
import { dialogHint, dialogInput, dialogLabel } from "./dialog-styles.ts";
import { CodexBelowStandardNote } from "./AccessSlider.tsx";
import {
  belowStandard,
  CODEX_BELOW_STANDARD_MODELS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import { noTranslate } from "../no-translate.ts";
import {
  partitionBackendModelsForPicker,
  modelListErrorMessage,
  modelSelectCursor,
  effortPickerOptions,
} from "../backend-model-selection.ts";

// The model, effort, permission mode and sandbox of the selected engine. The
// form holds every value: this draws them and reports a pick.
export function AgentModelSettings({
  isSpawn,
  targetEngine,
  modelFamily,
  setModelFamily,
  effort,
  setEffort,
  permissionMode,
  setPermissionMode,
  codexSandbox,
  setCodexSandbox,
  limited,
  claudeModels,
  access,
  backendModels,
  modelsLoading,
  modelsStarting,
  modelsError,
  engineUnavailable,
  codexChoiceBlocked,
  codexModelName,
  openCodeCatalogRejectsSelection,
  effortOptions,
  cancelPendingTemplateModelResolution,
}: {
  isSpawn: boolean;
  targetEngine: AgentBackendType;
  modelFamily: string;
  setModelFamily: (modelFamily: string) => void;
  effort: EffortLevel;
  setEffort: (effort: EffortLevel) => void;
  permissionMode: AgentInfo["permissionMode"];
  setPermissionMode: (mode: AgentInfo["permissionMode"]) => void;
  codexSandbox: CodexSandboxMode;
  setCodexSandbox: (sandbox: CodexSandboxMode) => void;
  limited: readonly string[];
  claudeModels: AgentInfo["claudeFamilyModels"];
  access: AgentAccess;
  // The engine's fetched list: null until it is read.
  backendModels: BackendModelWire[] | null;
  modelsLoading: boolean;
  modelsStarting: boolean;
  modelsError: { message: string; authError: boolean } | null;
  engineUnavailable: boolean;
  codexChoiceBlocked: boolean;
  codexModelName: string | null;
  openCodeCatalogRejectsSelection: boolean;
  effortOptions: ReturnType<typeof effortPickerOptions>;
  // A pick by hand wins over the template's model, which may still wait for
  // the list.
  cancelPendingTemplateModelResolution: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const isCodex = targetEngine === "codex";
  const isOpenCode = targetEngine === "opencode";
  const usesBackendModels = isCodex || isOpenCode;
  // Below Standard a Codex model that is not proven cannot be picked
  // (engineRunsAccess).
  const codexModelBlocked = (model: string) =>
    isCodex &&
    belowStandard(access) &&
    !CODEX_BELOW_STANDARD_MODELS.includes(model);
  return (
    <div className="agent-engine-settings agent-settings-fields">
      <div>
        <label style={{ ...dialogLabel, marginTop: 12 }}>
          {t("common.field.model")}
        </label>
        {(() => {
          // Codex model options come from the server (auth-aware via
          // model/list). On fetch failure OR an empty list we fall back to the
          // hardcoded CODEX_MODELS list so the dialog is still usable (an empty
          // fetched list would otherwise render a zero-option select). Claude
          // uses the static MODEL_FAMILIES list either way.
          const backendFetched =
            usesBackendModels && backendModels && backendModels.length > 0;
          const backendVisible = backendFetched
            ? backendModels.filter((m) => !m.hidden)
            : null;
          const pickerModels = backendVisible
            ? partitionBackendModelsForPicker(backendVisible, isOpenCode)
            : null;
          // Pin the stored model as an extra option whenever the rendered
          // list (the fetched list OR the CODEX_MODELS fallback) lacks it, so
          // editing never silently drops a value not offered on this login.
          const renderedModelIds = backendVisible
            ? backendVisible.map((m) => m.id)
            : CODEX_MODELS.map((m) => m.value);
          const storedNotInList =
            !isSpawn &&
            usesBackendModels &&
            !renderedModelIds.includes(modelFamily);
          return (
            <>
              <DialogSelect
                {...noTranslate()}
                value={modelFamily}
                onChange={(e) => {
                  cancelPendingTemplateModelResolution();
                  const next = e.target.value;
                  setModelFamily(next);
                  if (!isCodex)
                    setPermissionMode(
                      claudePermissionModeFor(next, permissionMode, limited),
                    );
                  if (
                    !isCodex &&
                    !claudeFamilySupportsMaxEffort(next, limited) &&
                    effort === "max"
                  )
                    // Same coercion target the server's validateEffort uses
                    // for an invalid Claude "max".
                    setEffort(DEFAULT_EFFORT);
                  // Dynamic backends keep only an effort the selected
                  // model lists (the server's rule for a model change).
                  if ((isCodex || isOpenCode) && backendVisible) {
                    const picked = backendVisible.find((m) => m.id === next);
                    if (picked) {
                      const nextEffort = selectSupportedEffort(
                        effort,
                        picked.supportedEfforts,
                        picked.defaultEffort,
                      );
                      if (nextEffort && nextEffort !== effort)
                        setEffort(nextEffort);
                    }
                  }
                }}
                style={{
                  ...dialogInput,
                  cursor: modelSelectCursor(usesBackendModels, modelsLoading),
                }}
                disabled={usesBackendModels && modelsLoading}
              >
                {usesBackendModels ? (
                  <>
                    {/* OpenCode picker order: Free, then
                                Pay-as-you-go, then Subscription. */}
                    {pickerModels && pickerModels.free.length > 0 && (
                      <optgroup label={t("dialogs.agent.modelTier.free")}>
                        {pickerModels.free.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {pickerModels ? (
                      isOpenCode ? (
                        <>
                          {pickerModels.available.length > 0 && (
                            <optgroup label={t("dialogs.agent.modelTier.payg")}>
                              {pickerModels.available.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {pickerModels.subscription.length > 0 && (
                            <optgroup
                              label={t("dialogs.agent.modelTier.subscription")}
                            >
                              {pickerModels.subscription.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </>
                      ) : (
                        pickerModels.available.map((m) => (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={codexModelBlocked(m.id)}
                          >
                            {m.label}
                          </option>
                        ))
                      )
                    ) : isCodex ? (
                      CODEX_MODELS.map((m) => (
                        <option
                          key={m.value}
                          value={m.value}
                          disabled={codexModelBlocked(m.value)}
                        >
                          {m.label}
                        </option>
                      ))
                    ) : null}
                    {storedNotInList && (
                      <option
                        key={modelFamily}
                        value={modelFamily}
                        disabled={codexModelBlocked(modelFamily)}
                      >
                        {t("common.model.currentOption")}
                      </option>
                    )}
                  </>
                ) : (
                  MODEL_FAMILIES.map((m) => (
                    <option key={m.family} value={m.family}>
                      {familyPickerLabel(m.family, claudeModels)}
                    </option>
                  ))
                )}
              </DialogSelect>
              {/* Only claim the login lacks the model once the check
                          has settled - while the list loads, the fallback
                          list is wrong for backend-model logins and the
                          message flashes on every open. */}
              {!isSpawn &&
                usesBackendModels &&
                storedNotInList &&
                !modelsLoading &&
                (backendVisible !== null || modelsError !== null) && (
                  <p
                    style={{
                      fontSize: 12,
                      color: "var(--red-text)",
                      margin: "3px 0 0",
                    }}
                  >
                    {t("common.model.currentIs", {
                      model: familyDisplayLabel(modelFamily),
                    })}{" "}
                    {modelsError
                      ? t("common.model.checkFailed")
                      : t("common.model.notOffered")}
                  </p>
                )}
            </>
          );
        })()}
        {codexChoiceBlocked && (
          <CodexBelowStandardNote model={codexModelName} error />
        )}
        {usesBackendModels && modelsLoading && (
          <p
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--orange-text)",
              margin: "3px 0 0",
            }}
          >
            {modelsStarting && isOpenCode
              ? t("common.model.startingOpenCode")
              : t("common.model.loading")}
          </p>
        )}
        {usesBackendModels && modelsError && !modelsLoading && (
          <p
            style={{
              fontSize: 12,
              color: "var(--red-text)",
              margin: "3px 0 0",
            }}
          >
            {engineUnavailable
              ? t("dialogs.agent.engineNeedsLinux")
              : modelListErrorMessage(i18n, isOpenCode, modelsError)}
          </p>
        )}
        {isOpenCode &&
          !modelsLoading &&
          !modelsError &&
          backendModels?.filter((model) => !model.hidden).length === 0 && (
            <p
              style={{
                fontSize: 12,
                color: "var(--red-text)",
                margin: "3px 0 0",
              }}
            >
              {t("common.model.noneConnected")}
            </p>
          )}
        {openCodeCatalogRejectsSelection && (
          <p
            style={{
              fontSize: 12,
              color: "var(--red-text)",
              margin: "3px 0 0",
            }}
          >
            {t("common.model.selectConnected")}
          </p>
        )}
      </div>
      {effortOptions.length > 0 && (
        <div>
          <label style={{ ...dialogLabel, marginTop: 12 }}>
            {t("common.field.effort")}
          </label>
          {/* The words come from the catalog (effortLabel), including for a
              level the table does not carry, which renders as its own id. */}
          <DialogSelect
            value={effort}
            onChange={(e) => {
              cancelPendingTemplateModelResolution();
              setEffort(e.target.value as EffortLevel);
            }}
            style={{
              ...dialogInput,
              cursor: "pointer",
            }}
          >
            {effortOptions.map((opt) => (
              <option key={opt.level} value={opt.level}>
                {effortLabel(i18n, opt.level)}
              </option>
            ))}
          </DialogSelect>
        </div>
      )}
      <div>
        <label style={{ ...dialogLabel, marginTop: 12 }}>
          {isCodex
            ? t("common.field.approvalPolicy")
            : t("common.field.permissionMode")}
        </label>
        <DialogSelect
          value={permissionMode}
          onChange={(e) => {
            cancelPendingTemplateModelResolution();
            setPermissionMode(e.target.value as AgentInfo["permissionMode"]);
          }}
          style={{
            ...dialogInput,
            cursor: "pointer",
          }}
        >
          {isOpenCode ? (
            <>
              <option value="default">
                {t("dialogs.agent.permission.ask")}
              </option>
              <option value="bypassPermissions">
                {t("dialogs.agent.permission.bypassAll")}
              </option>
            </>
          ) : isCodex ? (
            <>
              <option value="untrusted">
                {t("dialogs.agent.permission.codexUntrusted")}
              </option>
              <option value="on-request">
                {t("dialogs.agent.permission.codexOnRequest")}
              </option>
              <option value="never">{t("common.permission.codexNever")}</option>
            </>
          ) : (
            <>
              {claudeFamilySupportsAutoPermission(modelFamily, limited) && (
                <option value="auto">
                  {t("dialogs.agent.permission.claudeAuto")}
                </option>
              )}
              <option value="default">
                {t("dialogs.agent.permission.claudeDefault")}
              </option>
              <option value="acceptEdits">
                {t("dialogs.agent.permission.claudeAcceptEdits")}
              </option>
              <option value="bypassPermissions">
                {t("common.permission.claudeBypass")}
              </option>
            </>
          )}
        </DialogSelect>
        {!isCodex && permissionMode === "bypassPermissions" && (
          <p
            style={{
              ...dialogHint,
              color: "var(--text-ghost)",
              margin: "3px 0 0",
            }}
          >
            {t("dialogs.agent.permission.bypassHint")}
          </p>
        )}
      </div>
      {isCodex && (
        <div>
          <label style={{ ...dialogLabel, marginTop: 12 }}>
            {t("common.field.sandbox")}
          </label>
          <DialogSelect
            value={codexSandbox}
            onChange={(e) =>
              setCodexSandbox(e.target.value as CodexSandboxMode)
            }
            style={{
              ...dialogInput,
              cursor: "pointer",
            }}
          >
            <option value="read-only">{t("common.sandbox.readOnly")}</option>
            <option value="workspace-write">
              {t("common.sandbox.workspaceWrite")}
            </option>
            <option value="danger-full-access">
              {t("common.sandbox.dangerFullAccess")}
            </option>
          </DialogSelect>
        </div>
      )}
    </div>
  );
}
