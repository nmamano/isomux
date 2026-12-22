// Models: the Claude, Codex and OpenCode model and effort tables, and their labels.
// Imported through shared/types.ts.

import type { LogMessage } from "../i18n/log-message.ts";
import type { MessageKey, Translator } from "../i18n/translate.ts";
import { keyFrom } from "../i18n/translate.ts";
import type { AgentBackendType } from "./agents.ts";

// Model families - what users pick ("I want Opus"). Exact versions are an
// implementation detail that the system bumps centrally in FAMILY_TO_MODEL.
export type ModelFamily = "opus" | "fable" | "sonnet" | "haiku";

export type ClaudeModel = string;

// Before a family repoint, check the bundled CLI's model metadata and context
// resolver; bump @anthropic-ai/claude-agent-sdk if it cannot size the new model.
// The CLI has a 200k base fallback, but native-1M metadata, [1m], and runtime
// settings can override it. Opus 5.6 and Sonnet 5.6 have native-1M metadata
// in SDK 0.3.354 (checked 2026-12-21: the opus and sonnet aliases resolve to
// them, and a signed-in turn reports a 1M window); a missing string in
// sdk.mjs does not prove the model is unknown to the platform CLI binary.
export const FAMILY_TO_MODEL: Record<ModelFamily, ClaudeModel> = {
  opus: "claude-opus-5-6",
  fable: "claude-fable-5-2",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
};

// Update cloud defaults in the same change as FAMILY_TO_MODEL. See
// internal-docs/model-discovery-design.md (model release rule).
// Checked 2026-12-21 against Claude Code 2.1.354 (offline request captures):
// the opus alias sends claude-opus-5-6 on Vertex and us.…opus-5-6 from US
// regions, but eu.anthropic.claude-opus-5-5 from EU regions and
// apac.anthropic.claude-opus-5-5 from every ap- region (AWS lists Opus 5.6
// only in the us. geo profile). The opus row pins those same ids, so labels
// and limits read the model that runs; ca- regions take the us. profile like
// the other families (the CLI alone sends global there). Fable resolves to
// 5.2 on both. Recheck aliases on every release. Fable 5.2, read 2026-11-11, has the same shape as
// 5.1: Bedrock lists only the us. geo profile and global, Vertex lists
// global, us and eu. So Fable keeps no row.
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-opus-5-6.html
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-fable-5-2.html
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/fable-5-2
// Sonnet 5.6, read 2026-12-21: Bedrock lists only the us. and in. geo
// profiles and global, so the eu. and au. rows keep Sonnet 5.5 until AWS
// lists 5.6 there; Vertex lists global, us and eu.
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-6.html
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/sonnet-5-6
// Model IDs and source regions, read 2026-10-10:
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-5.html
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-5-5.html
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/sonnet-5-5
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/haiku-5-5
// Offline request captures, CLI 2.1.293, 2026-10-10: eu-west-1 uses eu.;
// ap-northeast-1 and ap-southeast-2 Opus use apac. Isomux uses the model
// cards' jp./au. profiles instead (no Sonnet geo profile in Japan).
// Source regions below are per profile, checked against both model cards.
// No global fallback: an unset pin must not change the office's geography.
// cliDefault: the model the bare alias sends where no pin applies, per
// provider (Claude Code 2.1.354, offline request captures 2026-12-21). On
// Bedrock regions in no geo (global-only, us-gov) the alias goes through a
// profile Isomux does not pin, so sonnet and haiku keep the conservative 4.5:
// shown older and limited, never effort or Auto sent to a model without it.
export const CLAUDE_BEDROCK_GEO_REGIONS = {
  us: [
    "us-east-1",
    "us-east-2",
    "us-west-1",
    "us-west-2",
    "ca-central-1",
    "ca-west-1",
  ],
  eu: [
    "eu-central-1",
    "eu-central-2",
    "eu-north-1",
    "eu-south-1",
    "eu-south-2",
    "eu-west-1",
    "eu-west-2",
    "eu-west-3",
  ],
  au: ["ap-southeast-2", "ap-southeast-4"],
  jp: ["ap-northeast-1", "ap-northeast-3"],
  in: ["ap-south-1", "ap-south-2"],
  // The other ap- regions the model cards list; only Opus has a row here.
  apac: [
    "ap-east-2",
    "ap-northeast-2",
    "ap-southeast-1",
    "ap-southeast-3",
    "ap-southeast-5",
    "ap-southeast-6",
    "ap-southeast-7",
  ],
} as const;

export const CLAUDE_CLOUD_MODEL_DEFAULTS = {
  opus: {
    bedrock: {
      us: "us.anthropic.claude-opus-5-6",
      eu: "eu.anthropic.claude-opus-5-5",
      au: "apac.anthropic.claude-opus-5-5",
      jp: "apac.anthropic.claude-opus-5-5",
      in: "apac.anthropic.claude-opus-5-5",
      apac: "apac.anthropic.claude-opus-5-5",
    },
    vertex: "claude-opus-5-6",
    vertexRegionVariable: "VERTEX_REGION_CLAUDE_5_6_OPUS",
    vertexRegions: ["global", "us", "eu"],
    cliDefault: { bedrock: "claude-opus-5-6", vertex: "claude-opus-5-6" },
    effortModel: "claude-opus-5",
  },
  sonnet: {
    bedrock: {
      us: "us.anthropic.claude-sonnet-5-6",
      in: "in.anthropic.claude-sonnet-5-6",
      eu: "eu.anthropic.claude-sonnet-5-5",
      au: "au.anthropic.claude-sonnet-5-5",
    },
    vertex: "claude-sonnet-5-6",
    vertexRegionVariable: "VERTEX_REGION_CLAUDE_5_6_SONNET",
    vertexRegions: ["global", "us", "eu"],
    cliDefault: { bedrock: "claude-sonnet-4-5", vertex: "claude-sonnet-5-6" },
    effortModel: "claude-sonnet-5",
  },
  haiku: {
    bedrock: {
      us: "us.anthropic.claude-haiku-5-5",
      eu: "eu.anthropic.claude-haiku-5-5",
      au: "au.anthropic.claude-haiku-5-5",
      jp: "jp.anthropic.claude-haiku-5-5",
    },
    vertex: "claude-haiku-5-5",
    vertexRegionVariable: "VERTEX_REGION_CLAUDE_HAIKU_5_5",
    vertexRegions: ["global", "us", "eu"],
    cliDefault: { bedrock: "claude-haiku-4-5", vertex: "claude-haiku-4-5" },
    effortModel: "claude-haiku-5-5",
  },
} as const;

// The model a Claude family runs where it differs from FAMILY_TO_MODEL, keyed
// by family (server/backends/claude-install-check.ts claudeFamilyModels): on
// Bedrock and Vertex, a family pin verbatim or the canonical Anthropic id of
// the alias's older default. Empty first-party.
export type ClaudeFamilyModels = Partial<Record<ModelFamily, ClaudeModel>>;

// The model id a Claude family runs in an env with these overrides.
export function claudeModelFor(
  family: ModelFamily,
  models: ClaudeFamilyModels = {},
): ClaudeModel {
  return models[family] ?? FAMILY_TO_MODEL[family];
}

// Default first (MODEL_FAMILIES[0]): opus. New-agent defaults, the welcome
// agent, and the validator fallback all key off MODEL_FAMILIES[0], mirroring
// CODEX_MODELS below.
export const MODEL_FAMILIES: { family: ModelFamily; label: string }[] = [
  { family: "opus", label: "Opus" },
  { family: "fable", label: "Fable" },
  { family: "sonnet", label: "Sonnet" },
  { family: "haiku", label: "Haiku" },
];

// Static model-family IDs Isomux can validate without asking a provider. This
// is also the source for the in-chat /model picker. OpenCode's connected model
// list is runtime-only, so request paths must keep accepting a well-formed
// provider/model ID when that list is not loaded.
export function knownModelFamiliesFor(
  agentType: AgentBackendType,
): readonly string[] | null {
  if (agentType === "claude") return MODEL_FAMILIES.map((m) => m.family);
  if (agentType === "codex") return CODEX_MODELS.map((m) => m.value);
  return null;
}

// Reasoning effort levels. Each backend reports the subset that a model
// supports. OpenCode variants use the exact matching values from this list;
// provider-specific names stay hidden. UI filters per backend and model.
export type EffortLevel =
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent";

// Ids only. The words are in the catalog under common.effort.*, reached
// through EFFORT_KEYS below, so the server's /effort and the UI's dialogs read
// the same level the same way in the reader's language
// (internal-docs/i18n-loop.md, S7).
export const EFFORT_LEVELS: { level: EffortLevel }[] = [
  { level: "minimal" },
  { level: "low" },
  { level: "medium" },
  { level: "high" },
  { level: "xhigh" },
  { level: "max" },
  { level: "ultra" },
  { level: "persistent" },
];

/** The catalog key for each level. The one id-to-key mapping in the codebase. */
export const EFFORT_KEYS: Record<
  EffortLevel,
  Extract<MessageKey, `common.effort.${string}`>
> = {
  minimal: "common.effort.minimal",
  low: "common.effort.low",
  medium: "common.effort.medium",
  high: "common.effort.high",
  xhigh: "common.effort.xhigh",
  max: "common.effort.max",
  ultra: "common.effort.ultra",
  persistent: "common.effort.persistent",
};

// Shared across backends: the spawn default for new agents/cronjobs and the
// coercion target when validateEffort rejects a value.
export const DEFAULT_EFFORT: EffortLevel = "high";

// Must name a free model the provider offers now: new offices fall back to it
// when OpenCode discovery fails at boot.
export const OPENCODE_DEFAULT_MODEL = "opencode/mimo-v2.6-flash-free";

/**
 * The catalog's words for `level`, in `t`'s language.
 *
 * A backend may report a level the table does not carry ("none"): its own id is
 * then the honest rendering, rather than a title-cased guess at English. That
 * is why the parameter is a plain string.
 */
export function effortDisplayLabel(
  t: Translator["t"],
  // A plain string, not EffortLevel: a backend can report a level the table
  // does not carry, and the honest rendering of that is its own id.
  level: string,
): string {
  const key = keyFrom(EFFORT_KEYS, level);
  return key ? t(key) : level;
}

/** effortDisplayLabel for a log writer: the catalog key, or the level itself. */
export function effortLabelParam(level: string): LogMessage | string {
  const key = keyFrom(EFFORT_KEYS, level);
  return key ? { key } : level;
}

// Codex model identifiers and their UI labels. Lives here (shared) so both
// the UI's display helpers and the server can reference the canonical set.
// Every slug is listed by `codex debug models` on codex-cli 0.179.0
// (2026-12-21). 0.160.0 dropped gpt-5.4 and gpt-5.4-mini.
// Default first (CODEX_MODELS[0]): gpt-6.3-astra, the model Codex 0.179.0
// marks isDefault for an API-key login (model/list, 2026-12-21). The Codex
// adapter's fallback model options are this list. Isomux follows Codex's own default (Nil, 2026-10-02): pickers and
// no-model spawns take the login's discovered default (codexDefaultModel), and
// this order is the fallback when discovery is unavailable (boot restore,
// failed discovery, offline dialogs). A ChatGPT login can lack gpt-6.3-astra.
// From 6.2 on, keep the two newest generations of each model line (the slug
// after its version: gpt-6.2-sol is the sol line, gpt-5.5 its own line). An
// upgrade that adds a generation removes the oldest (Nil, 2026-11-19);
// shared/types.test.ts checks it. gpt-5.6-terra is out although it is the
// second terra generation: OpenAI moves Codex from it to gpt-6.1-terra on
// 2026-12-23. A removed slug still works: Codex
// validation accepts any slug and familyDisplayLabel derives its label.
export const CODEX_MODELS: { value: string; label: string }[] = [
  { value: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { value: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { value: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { value: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { value: "gpt-6-luna", label: "GPT-6 Luna" },
  { value: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
  { value: "gpt-5.5", label: "GPT-5.5" },
];

// The model a new Codex agent gets when its spawn names none, from the login's
// discovered list: the visible model Codex marks isDefault, then
// CODEX_MODELS[0] when the list shows it, then the first visible model.
// Undefined when no model is visible. The UI pickers and the server share it.
export function codexDefaultModel(
  models: BackendModelWire[],
): string | undefined {
  const visible = models.filter((model) => !model.hidden);
  return (
    visible.find((model) => model.isDefault) ??
    visible.find((model) => model.id === CODEX_MODELS[0].value) ??
    visible[0]
  )?.id;
}

// Deterministic test-double model only. Production OpenCode agents must select
// a connected provider/model ID from pinned-runtime discovery.
export const OPENCODE_TRACER_MODEL = "opencode/fake";

// Extract a display version from the model id the family runs:
// "claude-opus-4-8" -> "4.8", "claude-fable-5-1" -> "5.1". Reads the numbers
// after "claude-<family>-" and stops before date stamps and suffixes
// ("us.anthropic.claude-haiku-4-5-20251001-v1:0" -> "4.5",
// "claude-sonnet-4-20250514" -> "4"). Null for an id without that shape, such
// as an inference-profile ARN.
export function modelVersionLabel(
  family: ModelFamily,
  models: ClaudeFamilyModels = {},
): string | null {
  const match = claudeModelFor(family, models).match(
    /claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?!\d)/i,
  );
  if (!match) return null;
  return match[2] ? `${match[1]}.${match[2]}` : match[1];
}

// "Sonnet (4.5)" for the Claude model pickers, or the family name alone when
// the model id hides its version.
export function familyPickerLabel(
  family: ModelFamily,
  models: ClaudeFamilyModels = {},
): string {
  const base = MODEL_FAMILIES.find((m) => m.family === family)?.label ?? family;
  const version = modelVersionLabel(family, models);
  return version ? `${base} (${version})` : base;
}

// Type guard for Claude's model families.
export function isClaudeFamily(s: string): s is ModelFamily {
  return s === "opus" || s === "fable" || s === "sonnet" || s === "haiku";
}

// "Opus 4.8" for Claude families and readable labels for model IDs from every
// backend. This is shared by the model picker and the log header. `models` is
// the env's ClaudeFamilyModels; a version it hides leaves the family name.
export function familyDisplayLabel(
  family: string,
  models: ClaudeFamilyModels = {},
): string {
  if (isClaudeFamily(family)) {
    const base =
      MODEL_FAMILIES.find((m) => m.family === family)?.label ?? family;
    const version = modelVersionLabel(family, models);
    return version ? `${base} ${version}` : base;
  }
  const codex = CODEX_MODELS.find((m) => m.value === family);
  if (codex) return codex.label;
  // provider/model, or provider/vendor/model: label from the last segment.
  const [, ...modelPath] = family.split("/");
  if (modelPath.length > 0 && modelPath.every(Boolean)) {
    return slugDisplayLabel(modelPath[modelPath.length - 1]);
  }
  if (/^gpt-/i.test(family)) return slugDisplayLabel(family);
  return family;
}

function slugDisplayLabel(value: string): string {
  const parts = value
    .split("-")
    .filter(Boolean)
    .filter((part) => !/^contributor$/i.test(part))
    .map((part) => {
      if (/^opencode$/i.test(part)) return "OpenCode";
      if (/^mimo$/i.test(part)) return "MiMo";
      if (/^gpt$/i.test(part)) return "GPT";
      if (/^v\d/i.test(part)) return `V${part.slice(1)}`;
      return part.charAt(0).toUpperCase() + part.slice(1);
    });
  if (parts[0] === "GPT" && parts.length > 1) {
    return `GPT-${parts.slice(1).join(" ")}`;
  }
  return parts.join(" ");
}

// OpenCode model providers do not identify the harness, so always show its cue.
// Claude never needs a cue. Keep the existing Codex surface difference explicit:
// listings omit it; headers show it when the model label does not name the engine.
export function showEngineCue(
  agentType: AgentBackendType,
  modelId: string,
  surface: "header" | "listing",
): boolean {
  if (agentType === "opencode") return true;
  if (agentType === "claude" || surface === "listing") return false;
  return !isClaudeFamily(modelId) && !/^gpt-/i.test(modelId);
}

// Migrate a legacy exact model ID (e.g. "claude-opus-4-6") to a family.
export function familyFromLegacyModel(model: string | undefined): ModelFamily {
  if (!model) return "opus";
  if (model.includes("fable")) return "fable";
  if (model.includes("opus")) return "opus";
  if (model.includes("sonnet")) return "sonnet";
  if (model.includes("haiku")) return "haiku";
  return "opus";
}

// Claude families that run an older model without effort and Auto in the
// caller's environment (server/backends/claude-install-check.ts
// limitedClaudeFamilies; the browser gets the member's list in
// SessionContext). Every gate below takes it; the default [] is first-party.

// Claude families that support the "max" effort level: the families whose
// supportedModels() row lists "max" in supportedEffortLevels. Every family
// does (SDK 0.3.354, 2026-12-21). Single source so the UI effort filters, the
// backend's listModels metadata, and server-side validateEffort stay aligned.
export function claudeFamilySupportsMaxEffort(
  family: string,
  limited: readonly string[] = [],
): boolean {
  return isClaudeFamily(family) && !limited.includes(family);
}

// Claude families that support effort levels: the families whose
// supportedModels() row sets supportsEffort. Every family does (SDK 0.3.354,
// 2026-12-21). For a family without it, the CLI drops the effort option and
// sends no effort parameter.
export function claudeFamilySupportsEffort(
  family: string,
  limited: readonly string[] = [],
): boolean {
  return isClaudeFamily(family) && !limited.includes(family);
}

// Static effort options for slash commands, filtered by backend + model
// family. Claude applies family-level rules, and a family without effort
// support gets none. Codex uses the static list without "persistent", which only
// some models have; model/list is the real allow-list. OpenCode exposes its dynamic per-model variants in the dialogs,
// so its slash command has no static list.
export function effortLevelsFor(
  agentType: AgentBackendType,
  modelFamily: string,
  limited: readonly string[] = [],
): { level: EffortLevel }[] {
  if (agentType === "codex")
    return EFFORT_LEVELS.filter((e) => e.level !== "persistent");
  if (agentType === "opencode") return [];
  if (!claudeFamilySupportsEffort(modelFamily, limited)) return [];
  return EFFORT_LEVELS.filter((e) => {
    if (["minimal", "ultra", "persistent"].includes(e.level)) return false;
    if (e.level === "max")
      return claudeFamilySupportsMaxEffort(modelFamily, limited);
    return true;
  });
}

// The effort an agent gets on a model that lists `supportedEfforts`: the
// current effort when the model lists it, else DEFAULT_EFFORT, else the
// model's own default, else its first level. `current` null asks for the
// default (a new agent, or a cleared effort). Undefined when the model lists
// no level. The dialogs and the agents routes share it.
export function selectSupportedEffort(
  current: EffortLevel | null,
  supportedEfforts: readonly { level: string }[],
  defaultEffort?: string,
): EffortLevel | undefined {
  const levels = supportedEfforts.map((option) => option.level);
  if (current !== null && levels.includes(current)) return current;
  if (levels.includes(DEFAULT_EFFORT)) return DEFAULT_EFFORT;
  if (defaultEffort !== undefined && levels.includes(defaultEffort))
    return defaultEffort as EffortLevel;
  return levels[0] as EffortLevel | undefined;
}

// Claude families allowed to use Isomux's "auto" permission mode (the /resolve
// auto-classifier). Gated for classifier reliability to the families whose
// SDK model row reports supportsAutoMode: every family (SDK 0.3.354,
// 2026-12-21).
export function claudeFamilySupportsAutoPermission(
  family: string,
  limited: readonly string[] = [],
): boolean {
  return isClaudeFamily(family) && !limited.includes(family);
}

// Backend-reported effort option for a model. `level` is the backend-specific
// effort enum value (Codex: ReasoningEffort string; Claude: EffortLevel string;
// OpenCode: an exact EffortLevel-named model variant).
export interface BackendEffortOptionWire {
  level: string;
  description?: string;
}

// Backend-reported model entry. `id` is what gets sent back as `modelFamily`
// on spawn/edit. `supportedEfforts` re-renders the effort picker per model.
export interface BackendModelWire {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  hidden?: boolean;
  isFree?: boolean;
  // OpenCode only: the model's provider is set up in OpenCode's config, not
  // found from an env key or a sign-in. Absent when OpenCode did not say.
  providerFromConfig?: boolean;
  supportedEfforts: BackendEffortOptionWire[];
  defaultEffort?: string;
}
