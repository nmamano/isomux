// The values of the agent form (EditAgentDialog): what a new engine or a template
// fills in, which fields hold an unsaved edit, and what a save sends.

import {
  AUTO_HANDOFF_TOKENS_MAX,
  AUTO_HANDOFF_TOKENS_MIN,
} from "../shared/auto-handoff.ts";
import {
  type AgentBackendType,
  type AgentInfo,
  type BackendModelWire,
  type CodexSandboxMode,
  type EffortLevel,
  MODEL_FAMILIES,
  DEFAULT_EFFORT,
  CODEX_MODELS,
  claudePermissionModeFor,
  NEW_AGENT_PERMISSION_MODE,
} from "../shared/types.ts";
import type { EditAgentReq } from "../shared/contract-shapes.ts";
import { agentVoiceChange, type AgentVoiceNames } from "../shared/voice.ts";
import type { AgentField } from "./settings-parts.ts";
import { templateEngineValues, type AgentTemplate } from "./agent-templates.ts";

export function codexNewEngineDefaults(): {
  permissionMode: AgentInfo["permissionMode"];
  codexSandbox: CodexSandboxMode;
} {
  return {
    permissionMode: NEW_AGENT_PERMISSION_MODE.codex,
    codexSandbox: "danger-full-access",
  };
}

export function agentEngineSwitchChanges(
  targetEngine: AgentBackendType,
  modelFamily: string,
  effort: EffortLevel,
  permissionMode: AgentInfo["permissionMode"],
  codexSandbox: CodexSandboxMode,
): EditAgentReq {
  return {
    agentType: targetEngine,
    modelFamily,
    effort,
    permissionMode,
    ...(targetEngine === "codex" ? { codexSandbox } : {}),
  };
}

// The mode the dialog shows: the one the agent runs with, so a stored Auto on
// a limited family shows as Ask.
export function initialPermissionModeFor(
  agent: AgentInfo | undefined,
  engine: AgentBackendType,
  limited: readonly string[] = [],
): AgentInfo["permissionMode"] {
  if (engine === "codex") {
    return agent?.permissionMode ?? codexNewEngineDefaults().permissionMode;
  }
  if (engine === "opencode")
    return agent?.permissionMode ?? NEW_AGENT_PERMISSION_MODE.opencode;
  return claudePermissionModeFor(
    agent?.modelFamily ?? MODEL_FAMILIES[0].family,
    agent?.permissionMode ?? NEW_AGENT_PERMISSION_MODE.claude,
    limited,
  );
}

// Measured against the mode the dialog opened with, so an unrelated save
// never rewrites a stored mode the dialog showed differently.
export function permissionModeChangeForEdit(
  shown: AgentInfo["permissionMode"],
  current: AgentInfo["permissionMode"],
): Pick<EditAgentReq, "permissionMode"> {
  return shown === current ? {} : { permissionMode: current };
}

export function templateValuesAfterEngineSwitch(
  template: AgentTemplate,
  targetEngine: AgentBackendType,
  backendModels: BackendModelWire[] | null,
  modelsFailed: boolean,
  limited: readonly string[] = [],
): Pick<
  ReturnType<typeof templateEngineValues>,
  "modelFamily" | "effort" | "permissionMode"
> {
  const targetDefaults =
    targetEngine === "codex"
      ? {
          modelFamily: CODEX_MODELS[0].value,
          effort: DEFAULT_EFFORT,
          permissionMode: codexNewEngineDefaults().permissionMode,
        }
      : targetEngine === "opencode"
        ? {
            modelFamily: "",
            effort: DEFAULT_EFFORT,
            permissionMode: NEW_AGENT_PERMISSION_MODE.opencode,
          }
        : {
            modelFamily: MODEL_FAMILIES[0].family,
            effort: DEFAULT_EFFORT,
            permissionMode: NEW_AGENT_PERMISSION_MODE.claude,
          };
  return templateEngineValues(
    template,
    targetEngine,
    targetDefaults,
    backendModels,
    modelsFailed,
    limited,
  );
}

// Every value the dialog's form holds, flattened for the unsaved-changes check
// `outfit` is pre-serialized because the form replaces the
// whole object on each swatch click, so identity says nothing.
export interface AgentFormSnapshot {
  name: string;
  cwd: string;
  outfit: string;
  // The agent's own voices, by provider.
  voiceNames?: AgentVoiceNames;
  customInstructions: string;
  targetEngine: AgentBackendType;
  modelFamily: string;
  effort: EffortLevel;
  permissionMode: AgentInfo["permissionMode"];
  codexSandbox: CodexSandboxMode;
  privileged: boolean;
  // The access slider stop.
  access?: string;
  // The chosen manager's user id ("" for none). Only an owner in edit mode
  // can change it.
  manager?: string;
  autoHandoff: boolean;
  // The threshold field as typed, in thousands of tokens.
  autoHandoffTokens: string;
}

// Does the form hold edits that closing would throw away? Agent memory is
// tracked separately by useMemoryEditor, so it comes in as its own flag.
// The free-text fields are trim-compared for the same reason handleSave trims
// before diffing: trailing whitespace the user can't see isn't a change worth
// a confirmation prompt. Exported for tests.
export function agentFormDirty(
  current: AgentFormSnapshot,
  baseline: AgentFormSnapshot,
  memoryDirty: boolean,
): boolean {
  return agentDirtyFields(current, baseline, memoryDirty).length > 0;
}

// The fields whose edits closing would throw away, by the rules of
// agentFormDirty: the parts' unsaved-edits dots read them through
// AGENT_FIELD_PART (ui/settings-parts.ts).
export function agentDirtyFields(
  current: AgentFormSnapshot,
  baseline: AgentFormSnapshot,
  memoryDirty: boolean,
): AgentField[] {
  const fields: AgentField[] = [];
  if (memoryDirty) fields.push("memory");
  const trimmed = ["name", "cwd", "customInstructions"] as const;
  for (const k of trimmed) {
    if (current[k].trim() !== baseline[k].trim()) fields.push(k);
  }
  const exact = [
    "outfit",
    "targetEngine",
    "modelFamily",
    "effort",
    "permissionMode",
    "codexSandbox",
    "privileged",
    "access",
    "manager",
    "autoHandoff",
  ] as const;
  for (const k of exact) {
    if (current[k] !== baseline[k]) fields.push(k);
  }
  if (agentVoiceChange(baseline.voiceNames, current.voiceNames))
    fields.push("voiceNames");
  // The threshold field shows only while the switch is on.
  if (
    current.autoHandoff &&
    current.autoHandoffTokens !== baseline.autoHandoffTokens
  )
    fields.push("autoHandoffTokens");
  return fields;
}

// The threshold field in thousands of tokens, as tokens: null unless it is a
// whole number of tokens in the sanity range. Parsed from the digits, so
// "123.456" is exactly 123_456.
export function parseAutoHandoffThousands(text: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const tokens = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return tokens >= AUTO_HANDOFF_TOKENS_MIN && tokens <= AUTO_HANDOFF_TOKENS_MAX
    ? tokens
    : null;
}
