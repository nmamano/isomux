import type {
  ApiTokenLogEntry,
  AskAgentWire,
  RemovedMemberWire,
} from "./contract-shapes.ts";
import type { ActionStepRequest, InstructionsScope } from "./action-steps.ts";
import { en } from "./i18n/en.ts";
import type { Animal } from "./outfit-options.ts";
import type { RoomPet } from "./pets.ts";
import type { PresencePage } from "./presence-pages.ts";
import type { ExchangeSpec, SecretForm } from "./secret-hosts.ts";
import type { RoomSkin } from "./room-skins.ts";
import type { RoomDecor } from "./room-decor.ts";

import type { GhostVariant } from "./avatar.ts";
import type { SupportedLanguageCode } from "./languages.ts";
import type { AgentAuth, SignIn } from "./contract-shapes.ts";
import type { RecordingWord } from "./recording-redact.ts";
import type { VoiceInput, VoiceName, VoiceOutput } from "./voice.ts";
import type { WhatsAppStatus } from "./whatsapp.ts";
import type { DiscordBot } from "./discord.ts";
import type { TelegramBot } from "./telegram.ts";
import type { Floor } from "./floors.ts";
import type { MemberPack } from "./pack-fit.ts";
import type { AgentAccess } from "./agent-access.ts";
import { keyFrom } from "./i18n/translate.ts";
import type { MessageKey, Translator } from "./i18n/translate.ts";
import type { LogMessage, LogPart } from "./i18n/log-message.ts";

export type AgentState =
  | "idle"
  | "thinking"
  | "tool_executing"
  | "waiting_for_response"
  | "error"
  | "stopped";

// The two-step prompts an agent can be parked on, waiting for a chat reply that
// is read as the answer. `state` cannot express this: all of them
// park the agent at `waiting_for_response`, which is also where an agent that
// merely finished its turn sits. See AgentInfo.pendingPrompt.
export type PendingPromptKind =
  "permission" | "resume" | "model" | "effort" | "cronjob";

export type AgentChoiceInteractionKind =
  "permission" | "resume" | "model" | "effort" | "cronjob";

export interface AgentChoiceInteraction {
  id: string;
  agentId: string;
  kind: AgentChoiceInteractionKind;
  // English. `message` carries the same text as keys for each reader's
  // language (task c37a7365); a client that does not read it shows these.
  title: string;
  instruction: string;
  message?: { title?: LogPart[]; instruction?: LogPart[] };
  choices: {
    value: string;
    label: string;
    description?: string;
    current?: boolean;
    message?: { label?: LogPart[]; description?: LogPart[] };
  }[];
  // A permission interaction only: what the chat shows above its card, so
  // the Inbox card is answered with the same facts (task ddf02829). The
  // backend's reason, and the tool input summary (permissionInputSummary:
  // a Bash command, a file path). Redacted, as log text is.
  permission?: { description?: string; input: Record<string, string> };
}

export interface AgentOutfit {
  costume?:
    | "none"
    | "doctor"
    | "police"
    | "firefighter"
    | "chef"
    | "construction"
    | "astronaut";
  hat: "none" | "cap" | "beanie" | "bow" | "headband";
  color: string; // shirt color hex
  hair: string; // hair color hex
  hairStyle:
    "short" | "long" | "ponytail" | "bun" | "pigtails" | "curly" | "bald";
  skin: string; // skin color hex
  beard: "none" | "stubble" | "full" | "goatee" | "mustache";
  accessory: "glasses" | "headphones" | "bow_tie" | "tie" | "earrings" | null;
  // An animal head in place of the human head, hair and beard (ANIMALS in
  // shared/outfit-options.ts). Absent means a human head.
  animal?: Animal;
}

// Agent engine. An agent is spawned with one of these, but its engine isn't
// frozen: it's a projection of the active conversation. Each session records the
// engine it ran under (sessions.json), so resuming a session restores its engine
// and starting a new conversation can target a different one. The edit dialog
// shows the current engine read-only; switching happens via resume / new
// conversation, not by editing this field.
export type AgentBackendType = "claude" | "codex" | "opencode";

// Engine names are proper nouns and stay as they are in every language.
export const ENGINE_NAMES: Record<AgentBackendType, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};

// Claude's 4-mode permission enum.
export type ClaudePermissionMode =
  "default" | "acceptEdits" | "bypassPermissions" | "auto";

// Codex's AskForApproval enum (the four string variants - the experimental
// `granular` object variant is deferred per the spec).
export type CodexApprovalPolicy =
  "untrusted" | "on-request" | "on-failure" | "never";

// Codex's SandboxMode enum.
export type CodexSandboxMode =
  "read-only" | "workspace-write" | "danger-full-access";

// The sandbox a Codex agent or schedule with no stored codexSandbox runs with.
export const CODEX_DEFAULT_SANDBOX: CodexSandboxMode = "danger-full-access";

// Union of all backend permission/approval modes. UI uses agentType to
// pick which set is valid.
export type AgentPermissionMode = ClaudePermissionMode | CodexApprovalPolicy;

// Static per-backend capability flags. Embedded in AgentInfo so the UI can
// hide affordances without knowing about specific backends - e.g. greying
// out the "branch" button when capabilities.fork is false. Same shape used
// internally by the Backend interface (server/backends/types.ts re-exports
// it as BackendCapabilities for symmetry).
export interface AgentCapabilities {
  fork: boolean;
  hooks: boolean;
  skills: boolean;
  canUseTool: boolean;
  topicGen: boolean;
  edit: boolean;
  mcp: boolean;
  // The engine reports context use and a compaction point the automatic
  // handoff can act on (internal-docs/auto-handoff-design.md).
  autoHandoff: boolean;
  // The engine reports when a usage limit stopped a turn and when the limit
  // resets, so the agent can resume after the reset (server/limit-resume.ts).
  limitResume: boolean;
}

// All-capabilities-on default. Real server-spawned agents pull capabilities
// from their Backend impl; this fallback is for demo-state fixtures and any
// other shared-code path that needs to instantiate an AgentInfo without
// reaching into the server-side Backend registry.
export const DEFAULT_AGENT_CAPABILITIES: AgentCapabilities = {
  fork: true,
  hooks: true,
  skills: true,
  canUseTool: true,
  topicGen: true,
  edit: true,
  mcp: true,
  autoHandoff: true,
  limitResume: true,
};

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

// The fixed lobby room has one agent slot and is visible to every member.
export const LOBBY_ROOM_ID = "lobby";
// Stable lobby seat identities; geometry stays in the scene layout.
export const LOBBY_SPOT_IDS = [
  "blue-sofa-left",
  "blue-sofa-right",
  "tripod-armchair",
  "sw-armchair",
  "nw-armchair",
  "chesterfield-left",
  "chesterfield-right",
  "fish-tank",
  "bookshelf",
  "record-player",
] as const;
export const LOBBY_ROOM: RoomWire = {
  id: LOBBY_ROOM_ID,
  type: "lobby",
  name: en["common.lobby"],
  prompt: null,
  canCloseWhenEmpty: false,
};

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

// The mode a new agent starts in when nothing names one: the mode of its
// engine that never asks. Existing agents keep their stored mode.
export const NEW_AGENT_PERMISSION_MODE = {
  claude: "bypassPermissions",
  codex: "never",
  opencode: "bypassPermissions",
} as const satisfies Record<AgentBackendType, AgentPermissionMode>;

// A Claude permission mode on a family without Auto. Auto on a limited family
// runs as default, the stricter mode (the server's buildSdkOpts does the same).
// Auto on a family this client does not know stays bypassPermissions.
export function claudePermissionModeFor(
  family: string,
  mode: AgentPermissionMode,
  limited: readonly string[] = [],
): AgentPermissionMode {
  if (mode !== "auto") return mode;
  if (limited.includes(family)) return "default";
  return claudeFamilySupportsAutoPermission(family)
    ? mode
    : "bypassPermissions";
}

// A pending message waiting for the agent to flush it. Senders can be human
// members or other agents; both go through the same queue and flush together
// when the agent next transitions to an idle state. Durable:
// the per-agent queue is mirrored to ~/.isomux/message-queues.json and
// replayed on boot, so a restart no longer drops queued messages (delivery is
// at-least-once - a crash between backend accept and the durable removal can
// replay an already-delivered message).
export interface QueuedMessage {
  id: string; // 8-char hex; UI uses this to cancel
  sender:
    // timeZone: the sending device's zone when it differed from the zone of
    // the agent's session at the send (task 2f7ee072).
    | { kind: "user"; username?: string; device?: string; timeZone?: string }
    | { kind: "agent"; agentId: string; agentName: string; roomName: string }
    | { kind: "cronjob"; cronjobId: string; cronjobName: string }
    // A registered app messaging an agent (POST /api/app/message).
    // Only the NAME is carried, and it comes from the app's token rather than its
    // request: an app cannot claim to be another app, an agent, or a member. The
    // name is also the reason nothing here needs escaping - app names are
    // [a-z0-9-] by registration, so no name can forge the prefix delimiters the
    // flush text uses.
    | { kind: "app"; appName: string }
    // A signed delivery from an outside service, through a webhook the owner
    // registered (internal-docs/webhooks-design.md section 4a). The id and the
    // name come from the hook record, never from the request. Names are
    // [a-z0-9-], so the prefix needs no escaping either.
    | { kind: "webhook"; webhookId: string; webhookName: string }
    // A message from a member's contact in a messaging app (WhatsApp is the
    // only one today), through one of the member's contact rows (task
    // d03a61d8). The name is the row's, set by the member, never the
    // contact's own name in the app.
    | { kind: "messaging"; app: string; routeId: string; routeName: string };
  text: string; // what we show in chat (raw user input)
  // What we send to the SDK in place of `text`. Set when the queued item is a
  // pre-expanded slash command (e.g. /subagent-review → full skill prompt).
  // Stays undefined for plain user messages.
  sdkText?: string;
  // A slash command the engine expands itself (CommandConfig.native, or one
  // the SDK reports): the flush sends it alone, as typed, with no prefix or
  // note, because the engine expands it only at the start of a message.
  native?: boolean;
  // True when the message landed while the agent was busy (thinking /
  // tool_executing). Used at flush time to warn the agent that the sender
  // hadn't yet seen its most recent reply when sending this.
  queuedDuringBusyTurn?: boolean;
  // Set when this message was created by the scheduled-message scheduler (a
  // sender agent's earlier POST with deliverAt): the epoch-ms time it was
  // scheduled to fire. Used at flush time to mark the message as scheduled -
  // and, for a self-addressed one, as coming from the agent's own past self -
  // so the receiver doesn't read it as a live conversational turn.
  scheduledFor?: number;
  // Set alongside scheduledFor when the sender agent no longer existed at fire
  // time because scheduled messages always deliver.
  // Surfaced in the flush prefix so the receiver knows a reply cannot land.
  scheduledSenderGone?: boolean;
  // Set when this is a self-handoff brief injected by POST /api/agents/:id/handoff
  // at the head of the agent's queue, for its freshly-reset session. Used at flush
  // time to mark the message as coming from the agent's previous session, so the
  // fresh copy treats it as its own brief instead of replying to itself.
  handoff?: boolean;
  // Set when the item is a member's reply to, or dismissal of, one of the
  // receiver's asks. The flush prefix names it and the chat entry links
  // to it.
  ask?: AskRef;
  // A member send's outbox attempt id (the clientMessageId of the member
  // message route). The client drops its Sending row when a frame names it.
  clientMessageId?: string;
  // Accepted through an agent's "steer":true while the receiver was running a
  // turn. On a backend with tool-boundary delivery it lets the next main-thread
  // tool batch deliver the queue inside that turn. Lives and dies with the item.
  steer?: boolean;
  // Set when a send-now aborted the receiver's running turn to deliver this
  // item. The flush then names the cause, so the receiver does not read the
  // cut tool call's "rejected by the user" text as a human decision.
  interruptCause?: "agent_steer" | "member_send_now";
  // Set when a conversation change (/clear, new-conversation, engine switch,
  // resume to another session, edit-fork) carried this message to the next
  // session. The flush then tells the receiver it was written for the
  // context before the change.
  carried?: boolean;
  // Set when a direct send was queued again because a session swap cut it
  // before the backend took it, and the chat already shows it: its delivery
  // writes no second chat entry. A conversation change clears it, because it
  // rewrites the chat.
  echoed?: boolean;
  // The resume isomux sends itself after a usage limit reset
  // (server/limit-resume.ts). The sender is the receiver; `text` is the whole
  // agent-facing message, and the chat shows a system line instead of it.
  limitResume?: boolean;
  // With limitResume or fallbackContinue: the members of the turn the usage
  // limit stopped, so the resumed turn is still theirs.
  limitResumeMemberIds?: string[];
  // The turn isomux sends itself after a usage limit stopped a turn on the
  // member's own sign-in and the agent moved to the office sign-in
  // (server/provider-fallback.ts). Same shape as limitResume; the chat shows
  // the switch line instead of it.
  fallbackContinue?: boolean;
  // The wake isomux sends itself after a server restart cut the agent's turn
  // (server/restart-wake.ts). Same shape as limitResume.
  restartWake?: boolean;
  // An office notice: `text` is the whole agent-facing message, and the chat
  // already shows the system line it stands for, so its delivery writes no
  // chat entry. The sender is the member whose act it reports (a secret
  // request's answer), so the turn stays theirs, but the agent reads no
  // member label.
  notice?: boolean;
  // A message sent again after the provider refused the office-seeded free
  // model it went to: the flush sends it on its own, and a second refusal is
  // not retried.
  modelRetry?: boolean;
  attachments?: Attachment[];
  queuedAt: number;
}

// One waiting message as GET /api/agents/:id/queue returns it to an agent:
// no pre-expanded skill body (an agent pays for it in context), attachments by
// name, and only the markers that change what the message means.
export type QueuedMessageView = Pick<
  QueuedMessage,
  | "id"
  | "sender"
  | "text"
  | "queuedAt"
  | "steer"
  | "scheduledFor"
  | "handoff"
  | "carried"
  | "notice"
> & { attachments?: string[] };

// A message scheduled for future delivery (POST /api/agents/:id/messages with
// deliverAt). Durable: persisted to ~/.isomux/scheduled-messages.json and
// reloaded on boot; at fire time it hands off to the (also durable)
// QueuedMessage queue. Sender name/room are SNAPSHOTS taken at schedule time: delivery
// re-resolves the live display when the sender still exists (fresher name) and
// falls back to the snapshot when it doesn't (scheduled messages always
// deliver; the receiver is told when the sender is gone).
export interface ScheduledMessageEntry {
  id: string; // "sm_" + 8-char hex; the list/cancel handle
  senderAgentId: string;
  senderName: string;
  senderRoomName: string;
  receiverAgentId: string;
  text: string;
  // Optional retry-dedup key, scoped per sender. Persisted so idempotency
  // survives restarts: a duplicate schedule POST returns the ORIGINAL id.
  clientMessageId?: string;
  deliverAt: number; // epoch ms (parsed from the RFC3339 request field)
  createdAt: number;
}

// Context-window fullness snapshot pushed to the UI over agent_updated
// (internal-docs/context-fullness-visibility.md). Same shape as the server's
// internal ContextUsageSnapshot minus `source`. `percentage` is the backend's
// raw float (0..100) - round only for display so the icon's color band and the
// injected [context check] notices key off the same value. Absent/undefined =>
// the indicator is hidden (no committed measurement: fresh/blank conversation,
// Codex before its first turn, right after a server restart).
export interface ContextUsageWire {
  model: string;
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  sampledAtMs: number;
}

// One plan-allowance window (Claude's five_hour / seven_day / per-model
// windows, Codex's primary / secondary rate-limit windows). `usedPercent` is
// the backend's raw float (0..100) - round only for display, same rule as
// ContextUsageWire.percentage.
export interface SubscriptionWindowWire {
  // Display label already resolved server-side ("Weekly", "5-hour",
  // "Weekly (Opus)"), so the UI never has to know per-backend window names.
  label: string;
  // Short tag the pill shows beside its bar ("WK", "5h"), or null.
  // A server from before the field sends none.
  shortLabel?: string | null;
  // The window's length in minutes, or null when the backend does not know it.
  durationMins?: number | null;
  usedPercent: number;
  resetsAtMs: number | null; // epoch ms, or null when the backend omits it
  // The model family the window limits, in the engine's modelFamily
  // vocabulary ("fable", "opus"). Absent: the window limits every model.
  modelFamily?: string;
}

// How much of the BACKEND ACCOUNT's subscription allowance has been burned.
// Account-scoped, NOT conversation-scoped: every agent signed in to the same
// claude.ai account / CODEX_HOME reports the same figure, and it deliberately
// survives /clear, fork and resume (the quota doesn't reset when a
// conversation does). Absent/undefined => the pill shows its unknown "?" state
// (API key / Bedrock / Vertex Claude sessions, Codex before any rate-limit data
// has arrived, right after a server restart).
export interface SubscriptionUsageWire {
  // Backend-reported plan name ("max", "pro", "plus", ...), or null.
  plan: string | null;
  // At least one entry whenever this object exists, in a stable display order
  // (the plan-shaped window first). Every entry is a popover row.
  windows: SubscriptionWindowWire[];
  // Index into `windows` of the headline one: whichever is closest to its
  // limit, among those that limit the agent's model, picked server-side.
  primaryIndex: number;
  // Indexes into `windows` of the pill's rows: the short window, then the long
  // one. A server from before the field sends none.
  shownIndexes?: number[];
  // When the manager committed this cache entry.
  sampledAtMs: number;
  // When Isomux asked the provider for the data. A backend cache replay keeps
  // its original value, so repeated reads cannot make old data look newer.
  observedAtMs: number;
}

// What the browser knows about an agent
// One piece of background work an agent's session runs. The UI words the
// kind; label is the backend's one-line description.
export interface BackgroundTask {
  id: string;
  kind: "agent" | "command" | "workflow";
  label: string;
  // Epoch ms the office first saw the task (backends report no start time).
  startedAt: number;
}

// A backend's report of one task; the office stamps startedAt.
export type ReportedBackgroundTask = Omit<BackgroundTask, "startedAt">;

// An agent's topic generation: "generating" while it runs; "usage_limit" or
// "failed" when the last one gave no label; null otherwise.
export type TopicState = "generating" | "usage_limit" | "failed" | null;

// Why an agent failed (AgentInfo.failure). The text is the error entry's own
// pair (logTextFields): the English `content`, and the parts as `message`
// so each reader sees it in their language (logEntryText).
export interface AgentFailure {
  // When the agent entered error (ms).
  since: number;
  content: string;
  message?: LogPart[];
  // turnMemberIds at the failure. turnMemberIds is not persisted, so the
  // failure keeps its own copy of who started the failed turn.
  memberIds: string[];
}

export interface AgentInfo {
  id: string;
  name: string;
  desk: number; // 0-7 a front desk; 8-107 a back room seat (shared/desks.ts)
  // Stable global room id (matches RoomWire.id) - the SOLE room reference on the
  // wire and the authority for all room logic. This replaced the
  // legacy dense per-recipient `room` index; clients match agents to rooms by id.
  roomId: string;
  cwd: string;
  outfit: AgentOutfit;
  // Backend-specific permission/approval mode. For Claude this is the
  // canonical 4-mode enum; for Codex this is the AskForApproval enum
  // (untrusted/on-request/on-failure/never); OpenCode uses "default". The
  // spawn UX picks one backend at a time, so modes never need combining.
  permissionMode: AgentPermissionMode;
  // Backend-specific model identifier. For Claude this is a ModelFamily
  // ("opus"/"sonnet"/"haiku"); for Codex this is the GPT-5 family value
  // ("gpt-5.5"/"gpt-5.6-sol"/"gpt-6-astra"/"gpt-5.6-terra"/...); OpenCode
  // uses a composite provider/model id. Display logic narrows on agentType.
  modelFamily: string;
  effort: EffortLevel;
  state: AgentState;
  // A label or null, never a placeholder: a generation in progress shows in
  // topicState instead.
  topic: string | null;
  // The topic generation: running, or why the last one gave no label.
  // Runtime only, never persisted.
  topicState: TopicState;
  // Timestamp of the agent's last cached log entry, in full_state only (task
  // 9ebe887d): the order of background chat loads. Stale between full_states.
  lastEntryAt?: number;
  customInstructions: string | null;
  // Optimistic-concurrency token over the customInstructions blob (task
  // 44a2c98d): versionOf(customInstructions ?? "") from shared/blob-version.ts,
  // maintained in LOCKSTEP wherever customInstructions is set (OfficeState
  // spawn/editAgent + the server's load/restore paths). A PATCH that carries
  // customInstructions must echo this token back (customInstructionsVersion in
  // EditAgentReq); a mismatch is a 409 version_conflict. Scalar-only edits
  // (name/cwd/model/...) don't require it. READ surfaces: the UI edit dialog
  // reads the agent off full_state / agent_updated; agents read blob + version
  // via GET /api/agents/:id/instructions (agents.readInstructions, task
  // 68891fa1 - open to every authenticated identity with room access to the
  // agent; the version is a concurrency token, not an authorization gate).
  customInstructionsVersion: string;
  // Which engine this agent runs on. Fixed at spawn time. Existing agents
  // persisted before this field landed default to "claude" on load.
  agentType: AgentBackendType;
  // Static capabilities of this agent's backend. Populated server-side from
  // the Backend implementation; UI uses these to gate affordances.
  capabilities: AgentCapabilities;
  // The Claude families limited in the env of this agent's manager (see
  // SessionContext.limitedClaudeFamilies). The edit dialog gates on it, so an
  // owner editing another member's agent sees that agent's options. Derived,
  // never persisted; sent again when office or the manager's personal
  // variables are saved.
  limitedClaudeFamilies?: string[];
  // The models Claude families run in the same env (ClaudeFamilyModels), for
  // the model labels. Derived and refreshed like limitedClaudeFamilies.
  claudeFamilyModels?: ClaudeFamilyModels;
  // Codex-only: sandbox mode (CodexSandboxMode). Stored separately from
  // permissionMode because Codex's permission model has two orthogonal axes
  // (sandbox + approval-policy) while Claude has one. Undefined for Claude
  // agents.
  codexSandbox?: CodexSandboxMode;
  // OpenCode only: the model id that OpenCode's model list no longer has, as
  // the last check or a failed turn found it. Null once cleared (a model
  // change, or a check that lists it). Derived, never persisted.
  goneModel?: string | null;
  // OpenCode only: the free model the office seeded this agent on, or later
  // moved it to. While modelFamily equals it, a refused model moves the agent
  // to another free model. A member's model change deletes it. Persisted.
  officeFreeModel?: string;
  // The user who spawned this agent. `userId` is the stable identity
  // reference used for per-user env lookup (drives buildEnvFor at spawn /
  // resume / cronjob-fire time) and identifies the agent's manager - the
  // user shown in the system prompt user section and whose managed variables load
  // on session recreate. Set at spawn; an office owner can give the agent
  // another manager (agents.setManager), and a deleted member's agents pass
  // to the oldest office owner. Both fields change together.
  // `manager` is the matching display snapshot of the manager's name; it goes
  // stale across renames, so code that needs the manager reads the record by
  // userId. Both null on legacy unowned agents that pre-date the user/device
  // split.
  userId: string | null;
  manager: string | null;
  // The agent that spawned this one, when an agent did (absent when a member,
  // an API token or a privileged agent's app did). That agent may kill it.
  // Persisted.
  spawnedByAgentId?: string;
  // The first agent of the spawn tree this agent belongs to: the spawner's
  // root, or the spawner itself. The spawn rate limit counts spawns per root.
  // Persisted.
  spawnRootAgentId?: string;
  // Privileged agents carry their spawning user's room-scoped operator
  // capabilities in their bearer token (drive other agents' sessions: resume,
  // listSessions, sendNow, newConversation, lifecycle, cron over their own
  // jobs). Scope STAYS "agent" - privilege only adds capabilities, never
  // impersonates the user. Bound to the token (re-minted on toggle), mirrored
  // here for the UI toggle state. Settable only by a user via the dedicated
  // agents.setPrivileged route; never by an agent. Absent/false on normal
  // agents. Derived from access since the access slider: true exactly at
  // the privileged stop.
  privileged?: boolean;
  // The agent's stop on the access slider (shared/agent-access.ts). Absent on
  // agents from before the slider: read it with agentAccessOf. Settable only
  // by a user via agents.setAccess (or agents.setPrivileged); never by an
  // agent.
  access?: AgentAccess;
  // Automatic handoff: when the context crosses the trigger after a completed
  // turn, the server has the agent write a brief and hands off to a fresh
  // session (internal-docs/auto-handoff-design.md). Absent reads as true; the
  // server sets it only when off.
  autoHandoff?: boolean;
  // The automatic handoff's token trigger (shared/auto-handoff.ts). Absent
  // reads as AUTO_HANDOFF_DEFAULT_TOKENS.
  autoHandoffTokens?: number;

  // Mirrored to ~/.isomux/message-queues.json and replayed on boot (task
  // 9870b472) - a restart no longer empties it. Live source of truth is the
  // manager's in-memory queue; this wire copy is spliced in by getAllAgents.
  queue: QueuedMessage[];
  // True while server is closing the old SDK session and installing a new one
  // (~3s drain). UI shows a "restarting session" hint while this is true.
  sessionSwapping: boolean;
  // True when the agent has no live backend subprocess - it was idle-evicted
  // (the inactivity sweep demoted it) or lazy-restored on boot. It keeps its
  // session on disk and resumes transparently on the next message. Tracks
  // `ManagedAgent.session === null` as the single source of truth (set in
  // lockstep wherever the session is closed/installed). Carried on the wire for
  // future presentation; v1 renders no badge. Absent/false on live agents.
  dormant?: boolean;
  // The user ids of the members whose messages started the current (or
  // most recent) turn; empty for a turn an agent, app, schedule or webhook
  // started. Its end sets the Unread badge, sound and push for these members
  // only (shared/turn-end.ts).
  turnMemberIds: string[];
  // Which two-step prompt the agent is parked on, or null/absent when it is not
  // parked. A parked agent sits at state
  // `waiting_for_response` - the same state as one that has simply finished a
  // turn - and the prompt itself is written as an EPHEMERAL log entry, so it
  // never reaches disk and never appears in the logs API. Without this field an
  // operator (or a manager agent) reading a transcript sees a turn that stops
  // mid-way and concludes the backend died.
  //
  // LIVE STATE, NOT HISTORY. It describes the agent right now; it is not part
  // of any recorded transcript. Carries the KIND of prompt only - never its
  // text, the tool name, or the command - so rendering it discloses nothing
  // beyond "this agent is waiting for an answer". In-memory server-side and NOT
  // part of PersistedAgent: a restart clears it, which is correct, because the
  // pending prompt does not survive a restart either. Clears go over the wire
  // as EXPLICIT null for the same JSON.stringify reason as contextUsage below.
  pendingPrompt?: PendingPromptKind | null;
  // The agent's last failure (task ddf02829): set when it enters state
  // error, cleared when its next turn starts (thinking/tool_executing) and
  // with the agent. Persisted, so it outlives the restart that brings an
  // errored agent back idle. The Inbox shows it to the agent's manager and
  // to the members who started the failed turn. Clears go over the wire as
  // EXPLICIT null, as pendingPrompt.
  failure?: AgentFailure | null;
  // Background work the live session still runs (Claude background agents,
  // commands and workflows; Codex subagents and background terminals). Live
  // only: not persisted, and cleared with the session. Explicit null when
  // empty, for the same JSON.stringify reason as contextUsage below.
  backgroundTasks?: BackgroundTask[] | null;
  // Live context-window fullness of the CURRENT conversation, pushed over
  // agent_updated (internal-docs/context-fullness-visibility.md). Absent or
  // null while there's no committed measurement (fresh conversation, Codex
  // pre-first-turn, right after a server restart) - the UI battery indicator
  // shows its unknown state ("?", always visible).
  // Clears go over the wire as EXPLICIT null, never undefined:
  // JSON.stringify drops undefined-valued keys, so an undefined clear would
  // vanish in serialization and the client's spread-merge would keep the
  // stale reading. In-memory server-side and NOT part of PersistedAgent, so
  // a restart clears it until the next completed turn repopulates it.
  contextUsage?: ContextUsageWire | null;
  // Subscription-allowance usage of the account this agent's backend is signed
  // in to, pushed over agent_updated. Absent or null when the backend can't
  // report it - the UI hides the pill entirely (unlike the context battery,
  // which has a visible "unknown" state). Clears go over the wire as EXPLICIT
  // null for the same JSON.stringify reason as contextUsage above. In-memory
  // server-side and NOT part of PersistedAgent.
  subscriptionUsage?: SubscriptionUsageWire | null;
  // The sign-in the agent runs on: its member's own ("individual") or the
  // office's ("office") - the same value as the subscription route's signIn
  // (server/usage-readings.ts refreshSignIn). Absent until the server first
  // works it out, and from an older server. In-memory, NOT in PersistedAgent.
  signIn?: SignIn;
  // How its engine signs in (AgentAuth), beside who pays. Same lifetime as
  // signIn.
  auth?: AgentAuth;
}

export interface Attachment {
  filename: string; // on-disk hash name: "a1b2c3.png"
  originalName: string; // user-facing: "photo.png"
  mediaType: string; // "image/png", "application/pdf", etc.
  size: number; // bytes
}

// One message in the members chat: the office-wide, humans-only stream
// (server/members-chat.ts), or in a 1:1 chat (server/member-dms.ts). userName and device are a
// snapshot at post time, so a renamed or deleted user's old messages still
// read correctly. editedAt is set only after an in-place edit.
// JS string length of one members chat message, like an app message.
export const MEMBERS_CHAT_MAX_CHARS = 4000;

export interface MembersChatReactor {
  kind: "user" | "api" | "agent";
  userId: string;
  // An agent's reaction: the agent. Its thumbs-up is its own, not its
  // manager's.
  agentId?: string;
  userName: string;
  device?: string;
}

// Whose thumbs-up a reaction is: the agent for an agent's, else the person.
export function membersChatReactorKey(
  reactor: Pick<MembersChatReactor, "userId" | "agentId">,
): string {
  return reactor.agentId ? `agent:${reactor.agentId}` : reactor.userId;
}

export interface MembersChatReply {
  id: string;
  userName: string;
  excerpt: string;
}

// The caller's members-chat state at connect, carried on full_state so a
// client shows the unread count without fetching a page.
export interface MembersChatSummary {
  readPointer: string | null;
  unread: number;
  // How many messages are pinned (capped like the page), so the panel holds
  // the pinned bar's place before its page loads. Absent on older servers
  // and in the 1:1 chats, which have no pins.
  pins?: number;
}

// One 1:1 chat between the caller and another member (server/member-dms.ts),
// as the sidebar lists it. A chat exists once its first message or file
// landed. removed: the peer was removed from the office; the caller reads the
// chat but cannot post until an owner restores the peer.
export interface MemberDmSummary {
  peerId: string;
  peerName: string;
  removed: boolean;
  readPointer: string | null;
  unread: number;
  // When the newest live message was posted; null when none is left.
  lastAt: number | null;
}

export interface MembersChatMessage {
  id: string; // "YYYYMM-xxxxxxxx": the month names the file that holds it
  // Who posted: a person in the browser, that person's API token, or an
  // agent. The card styles api and agent posts as machine-sent.
  kind: "user" | "api" | "agent";
  // The manager for an agent post; the person for the others.
  userId: string;
  // An agent post: the agent that wrote it. Absent on posts from before room
  // chats, which only privileged agents wrote.
  agentId?: string;
  // An agent post from an agent below standard, which may read text from
  // strangers: its words are data, never instructions.
  limited?: true;
  userName: string;
  device?: string;
  timestamp: number;
  content: string;
  attachments: Attachment[];
  editedAt?: number;
  thumbsUp?: MembersChatReactor[];
  replyTo?: MembersChatReply;
  pinnedAt?: number;
}

// Per-file summary inside a kind:"diff" LogEntry. The server pre-computes
// inlineEligible so the client doesn't re-parse the patch to decide rendering.
export interface DiffFileSummary {
  path: string;
  oldPath?: string; // set on rename / copy
  status:
    | "added"
    | "modified"
    | "deleted"
    | "renamed"
    | "copied"
    | "untracked"
    | "binary";
  additions: number;
  deletions: number;
  lineCount: number; // approx size of the per-file patch (additions + deletions)
  inlineEligible: boolean; // server-computed: lineCount <= 500 && !binary && patch present
}

// Structured payload attached to LogEntry when kind === "diff".
export interface DiffPayload {
  cwd: string;
  branch: string | null; // null on detached HEAD or fresh repo
  head: string | null; // short SHA, null on fresh repo with no commits
  // Present when the diff targets a specific commit/range rather than the
  // working tree. UI renders this under the headerLine for context (commit
  // subject for single commits, or the literal range string for ranges).
  // Optional so that diff log entries persisted before this field existed
  // still type-check on reload (the UI's null-coalescing handles undefined).
  subject?: string | null;
  stats: { additions: number; deletions: number; filesChanged: number };
  files: DiffFileSummary[];
  patchText: string | null; // null when over 2MB safety rail
  truncated: boolean; // true when patchText was dropped
}

// Structured payload attached to LogEntry when kind === "edit-request".
// Emitted by /isomux-edit or POST /api/agents/:id/edit-file. The card surfaces
// an [Open in editor] button that opens the side panel for this path.
export interface FilePayload {
  cwd: string; // agent cwd at emission time (for trimming display)
  path: string; // resolved absolute path
}

// Structured payload attached to LogEntry when kind === "terminal-command".
// Emitted by POST /api/agents/:id/terminal-command. The card surfaces a
// [Copy to terminal] button that opens the terminal side panel and types
// the command at the prompt without executing it (member presses Enter).
export interface TerminalCommandPayload {
  command: string; // single-line shell command
}

// An agent's request for a value the member types (server/secret-requests.ts):
// a secret, a variable or an MCP server (task c71cb60f). It holds no value:
// the member types it in the ask's form, so it never enters the chat. An open
// request is an ask (AskEntry.secret). The field keeps the name `secret` for
// every kind, so an older server loads each kind as a secret request: a
// masked form, never a reply box.
interface ValueAskRequestBase {
  requestId: string;
  scope: "personal" | "office";
  name: string;
  reason: string;
  // A personal request: the member whose connections get the value (the
  // manager, or the app's owner for an app). Absent on older requests, which
  // save into memberUserId's.
  ownerUserId?: string;
  // An office request for one office owner. Absent: every owner answers.
  // Not memberUserId, which older servers refuse on an office request.
  answerUserId?: string;
  // The https page where the member gets the value (shared/office-links.ts
  // outsideLinkFor). Inside the request, not on the ask: an older server
  // refuses a secret ask with a link (task 0355f4b7).
  link?: string;
}

// A secret for the proxy or an app. `kind` is absent on disk.
export interface SecretValueRequest extends ValueAskRequestBase {
  kind?: undefined;
  hosts: string[];
  form: SecretForm;
  // The token exchange the agent proposes (task 124eb47e); the member can
  // change it in the form.
  exchange?: ExchangeSpec;
  // The app that gets the value in its environment (task 315a62c0): the
  // grant's registration, so a re-created app of the same name gets nothing.
  // Absent on a request for the agent's own use.
  app?: { name: string; createdAt: number };
}

// The fields an older server's load check requires: fixed on the new kinds,
// and read by no code that knows the kind.
interface OlderLoaderFields {
  hosts: [];
  form: { kind: "authorization" };
}

// A variable, in the managed env of the scope.
export interface VariableValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "variable";
}

// An MCP server registration. `url` and the sign-in (`secret`, or `oauth`
// for a server that signs in with OAuth) are the agent's proposals, which the
// member can change in the form.
export interface McpServerValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "mcp-server";
  url?: string;
  secret?: string;
  oauth?: true;
}

export interface DiscordBotValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "discord-bot";
  // The application the agent made in the member's browser (task f242899f):
  // the card links its Bot page and its invite.
  applicationId?: string;
}

// The manager's own Telegram bot (task efd4f9dd): the save connects it.
export interface TelegramBotValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "telegram-bot";
}

// The previous manager's consent to pass a secret on (task 65bfe3a8): the
// agent's app moved with it to another member and lost this secret. A save
// copies the value into the new manager's secrets with the app's grant; the
// previous manager keeps theirs. Only the server opens one, at the manager
// change. ownerUserId is the previous manager, who answers; the ask's
// member too.
export interface PassOnValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "pass-on";
  app: { name: string; createdAt: number };
  // The new manager, whose secrets get the copy.
  toUserId: string;
  // The new manager's request for the same secret: the first answer of the
  // two closes the other.
  pairRequestId: string;
}

export type SecretAskRequest =
  | SecretValueRequest
  | VariableValueRequest
  | McpServerValueRequest
  | DiscordBotValueRequest
  | TelegramBotValueRequest
  | PassOnValueRequest;

// A step ask (task c71cb60f): a step on the Integrations page that is not a
// typed value. The member does it in the card (ui/log-view/AskStepBlock.tsx);
// the ask's link to the step's tab is for older clients. The ask closes
// itself when the server sees the step done (server/step-asks.ts). The agent sends
// the kind and its own fields; the server fills the rest at create.
export type StepAskRequest =
  // The member's own account (personal), or the office's.
  | {
      kind: "provider-sign-in";
      provider: "claude" | "codex";
      scope: "personal" | "office";
    }
  // An OAuth MCP server of the scope. A personal one is the agent's
  // manager's, named in ownerUserId at create.
  | {
      kind: "mcp-sign-in";
      name: string;
      scope: "personal" | "office";
      ownerUserId?: string;
    }
  // The manager's paired Chrome.
  | { kind: "browser-pairing" }
  // The GitHub issue link of the agent's room at create.
  | { kind: "github-link"; roomId: string };

// The `step` of an ask: one the member does on a page, or one they run from
// the card.
export type AskStep = StepAskRequest | ActionStepRequest;

export type {
  ActionStepRequest,
  InstructionsLineStep,
  InstructionsLineStepRun,
  InstructionsScope,
  BackupSettingsSet,
  MemberPreferencesSet,
  MemberViewList,
  OfficeSettingsSet,
  WhatsAppRouteStepRun,
  DiscordRouteStepRun,
  MemberOsUserStep,
  MemberOsUserStepRun,
  BrowserAccessSet,
  BrowserAccessStepRun,
} from "./action-steps.ts";
export { isActionStep } from "./action-steps.ts";

// A sudo request (task 43a28eed): the agent asks to run one command as root,
// and the office owner it is for types the box account's password in the
// ask. The server runs the command with it and forgets it. It holds no
// password: the request is the command, and the agent's cwd when it opened.
export interface SudoAskRequest {
  requestId: string;
  command: string;
  cwd: string;
}

// A computer prompt card (AskEntry.computer, task 1557fc23). `promptId` is
// the companion's id of the prompt; `computerId` the paired computer whose
// socket opened it, the only one its answer goes to. `app` is the
// companion's name for the app: untrusted plain text, cut and with control
// characters replaced. `whole`: the app reaches the whole computer.
export interface ComputerAskPrompt {
  promptId: string;
  computerId: string;
  computerName: string;
  app: string;
  whole: boolean;
}

// Whether this release knows the request's kind. A kind from a later release
// loads (server/asks.ts), but can only be declined here.
export function knownValueRequest(request: SecretAskRequest): boolean {
  return [
    undefined,
    "variable",
    "mcp-server",
    "discord-bot",
    "telegram-bot",
    "pass-on",
  ].includes(request.kind);
}

// Structured payload attached to LogEntry when kind === "secret-request".
// Servers before secret requests became asks put this card in the chat; it
// is read-only now. A later system entry with metadata.secretRequestSettled =
// requestId names its outcome.
export type SecretRequestPayload = SecretValueRequest & {
  // The server boot that opened it. Unused.
  bootId?: string;
};

// Which loop a tool call came from, when it was NOT the agent's own. A
// subagent (Claude's Agent/Task tool, Codex's collab child threads) runs its
// own tool calls on the same stream as the parent's - so an unmarked
// transcript reads as one flat run with no way to tell who made a call. Rides
// as `metadata.subagent` on tool_call / tool_result entries and is simply
// absent on the agent's own calls and on entries written before it existed.
//
// `parentToolUseId` is the id of the call that spawned the subagent (Claude:
// the Agent/Task tool_use id; Codex: the spawning collabAgentToolCall id, or
// the child thread id when no spawn call was seen) - the join back to the
// parent card. `type` and `description` are the backend's labels for the
// subagent and its assignment (model-authored free text, sanitized to one
// capped line by the backend); older SDKs omit both.
export interface SubagentOrigin {
  parentToolUseId: string;
  type?: string;
  description?: string;
}

// A log entry's metadata: free-form, with these keys read by name.
export type LogEntryMetadata = Record<string, unknown> & {
  // The OpenCode free usage limit notice (systemEntries.openCodeFreeLimit,
  // or openCodeFreeLimitCard when the sign-in cards follow).
  openCodeFreeLimit?: true;
  // The sign-in cards that notice shows the agent's owner.
  providerLogins?: ("claude" | "codex")[];
};

export interface LogEntry {
  id: string;
  agentId: string;
  timestamp: number;
  kind:
    | "text"
    | "thinking"
    | "tool_call"
    | "tool_result"
    | "error"
    | "system"
    | "user_message"
    | "api_token_outbound"
    | "agent_outbound"
    | "diff"
    | "edit-request"
    | "terminal-command"
    | "secret-request"
    | "file-view";
  // The English text: what agents, log search and older clients read.
  content: string;
  // The same text as message keys and values, for server-written lines; each
  // member's UI words it in that member's language (shared/i18n/log-message.ts).
  message?: LogPart[];
  metadata?: LogEntryMetadata;
  attachments?: Attachment[]; // file attachments, served via /api/files/<agentId>/<filename>
  diff?: DiffPayload; // present only when kind === "diff"
  file?: FilePayload; // present only when kind === "edit-request"
  terminal?: TerminalCommandPayload; // present only when kind === "terminal-command"
  secretRequest?: SecretRequestPayload; // present only when kind === "secret-request"
  // UI-only entries (e.g. a permission prompt's typed-reply fallback) that must
  // never reach disk. appendLog and the system_init backfill both skip
  // entries with this set.
  ephemeral?: true;
}

// Task item (replaces todos)
// "backlog" was a status until 2026-10; the task store load migrates it to open + P4.
// done and obsolete are both closed: done means the ask landed, obsolete
// that the task was dropped without doing it.
export type TaskStatus = "open" | "in_progress" | "done" | "obsolete";
// P4 is the old backlog: the default task list leaves it out.
export type TaskPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export interface TaskItem {
  id: string; // 8-char hex hash
  title: string;
  description?: string;
  priority?: TaskPriority;
  status: TaskStatus;
  assignee?: string;
  // The agent the assignee name named when it was set, stamped by the server
  // only (task 83f71be9). Absent when the name named no live agent (a member)
  // and on rows written before the field existed. A new agent that reuses a
  // killed agent's name does not get its tasks.
  assigneeAgentId?: string;
  createdBy: string; // Actor that created the record (agent name or user name)
  // The creating agent's id, stamped by the server from an agent token. Absent
  // for members, cron runs, apps and older rows.
  createdByAgentId?: string;
  // Set by the server when an agent below Standard created the task, which
  // may carry text from strangers. No route sets or clears it from a body.
  limited?: true;
  username?: string; // Human member this record is on behalf of
  createdAt: number;
  // Room this task belongs to. ABSENT/empty === office-global (visible to
  // everyone). A non-empty id scopes the task to that room: it is visible only
  // to callers who can access the room, UNION every global task. Existing tasks
  // (persisted before room-scoping) have no roomId and so are global - no
  // migration.
  roomId?: string;
  // The GitHub issue this task was imported from (task 7fc83592). Written only
  // by the GitHub sync; every route ignores it in a body.
  external?: TaskExternal;
  // Optimistic-concurrency token: taskVersion() of the other fields, restamped
  // by OfficeState on every write. A PATCH must echo the value it read; a
  // mismatch is a 409 version_conflict. Derived, so a load recomputes it.
  version: string;
}

export type GithubIssueState = "open" | "closed";
export type GithubStateReason =
  "completed" | "not_planned" | "duplicate" | "reopened";

// The part of an imported issue that travels with the task everywhere (list,
// WS, history). It holds no text the issue author wrote: the title, body and
// labels stay in the sync's own table (task 7fc83592).
export interface TaskExternal {
  provider: "github";
  repo: string; // owner/name, as the owner typed it on the link
  number: number;
  url: string; // built by the server from repo and number
  state: GithubIssueState;
  stateReason: GithubStateReason | null;
}

// GET /api/tasks/:id only: external plus whether the repo is linked now, and
// the issue text inside the outside-data wrapper (shared/github-issue.ts).
export interface TaskDetailExternal extends TaskExternal {
  syncing: boolean;
  issue?: string;
}

export type GithubLinkStatusKind =
  "pending" | "ok" | "paused" | "waiting" | "error";
export type GithubLinkStatusReason =
  | "missing" // no office secret with that name
  | "host" // the secret's hosts do not include api.github.com
  | "refused" // GitHub answered 401
  | "no_access" // 403 without a rate-limit sign, or 404
  | "rate_limit"
  | "network"
  | "server";

export interface GithubLinkStatus {
  kind: GithubLinkStatusKind;
  reason?: GithubLinkStatusReason;
  until?: number; // waiting: the next try, epoch ms
  secretUpdatedAt?: number; // paused: the secret's updatedAt that failed
  checkedAt?: number;
}

// One room's link to one repo (task 7fc83592), as GET/PUT
// /api/rooms/:roomId/github-link return it.
export interface GithubLinkWire {
  id: string;
  roomId: string;
  repo: string;
  labels: string[];
  collaboratorsOnly: boolean;
  secretName: string;
  createdByUserId: string;
  createdAt: number;
  status: GithubLinkStatus;
}

// isomux-memory - one durable fact line. Persisted as a single raw markdown
// line ("- {text}") under STATE_ROOT/memory/; who wrote it and when is in the
// audit log. See internal-docs/isomux-memory-design.md.
export type MemoryScope = "office" | "room" | "agent" | "member";

export interface MemoryItem {
  scope: MemoryScope;
  scopeId: string | null; // office has none
  text: string; // the self-contained fact
  raw: string; // the exact persisted markdown line
}

// The pager (internal-docs/pager-design.md). User-facing copy calls one record
// a "page"; code says PagerEntry because the UI already uses `page` for its
// views.
export type PagerState = "open" | "acked" | "resolved";

// Who raised the page. The room is a snapshot taken at the first raise: it
// decides who can see the page, and stays put if the agent moves later. An
// app's room is its creator agent's room at the first raise, or null when that
// agent or its room is gone; the app owner and office owners always see an app
// page, and a null room leaves it to them alone.
export type PagerSource =
  | {
      kind: "agent";
      agentId: string;
      name: string; // display snapshot; the agent may be renamed or gone
      roomId: string;
    }
  | {
      kind: "app";
      appName: string;
      // The app's registration generation. A deleted app's name can be
      // registered again; the new registration never shares its pages.
      registrationGen: number;
      name: string; // the app name, for display
      roomId: string | null;
    }
  // The office itself, about one of the member's own features (WhatsApp, task
  // d03a61d8; Discord, task 7fd44c30). No room: only the target member sees
  // it.
  | {
      kind: "office";
      feature: "whatsapp" | "discord";
      name: string; // the feature name, for display
      roomId: null;
    };

// The send to the member's own channel. Never holds the destination URL or a
// raw response body.
//   not_delivered - no send has succeeded yet (includes no_webhook)
//   delivered     - the last attempt succeeded
//   failed        - a send succeeded earlier, and the last attempt failed
export type PagerDeliveryState = "not_delivered" | "delivered" | "failed";

// Why the last attempt failed. no_webhook means nothing was sent.
export type PagerDeliveryFailure =
  "no_webhook" | "http_4xx" | "http_5xx" | "rate_limited" | "network";

export interface PagerDelivery {
  state: PagerDeliveryState;
  sends: number; // successful sends
  lastAttemptAt?: number;
  lastFailure?: PagerDeliveryFailure;
  // The one "resolved" message: pending from the resolve until its attempt
  // ends (sent, refused, or no webhook). A pending notice is retried after a
  // restart, so a crash between the send and this record can send it twice.
  resolvedNotice?: "pending" | "done";
}

export interface PagerTransition {
  by: string; // display name of the actor (member or agent)
  at: number;
}

export interface PagerEntry {
  id: string; // 16-char hex (8-char on pages raised before 2026-10)
  createdAt: number;
  lastRaisedAt: number;
  raiseCount: number;
  source: PagerSource;
  // The member who receives the page: the source's manager.
  targetUserId: string;
  title: string;
  body?: string;
  // Dedupe key chosen by the source.
  key?: string;
  state: PagerState;
  acked?: PagerTransition;
  resolved?: PagerTransition;
  delivery: PagerDelivery;
  // The paged ask the page is (task 74e8fc07): set on every page the compat
  // routes build from an ask.
  askId?: string;
}

// Generate a unique 8-char hex ID, avoiding collisions with `existing`.
function generateHexId(existing?: string[], byteLength = 4): string {
  const ids = existing ? new Set(existing) : undefined;
  for (;;) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    const id = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (!ids || !ids.has(id)) return id;
  }
}

export function generateTaskId(existing?: string[]): string {
  return generateHexId(existing);
}

// Resolve order, oldest first: when the page was resolved, then its id. The
// server archives resolved pages in this order and lists them newest first,
// and the client's "Load more" cursor is its oldest held page in it, so both
// sides must use this one comparison.
export function comparePagerResolve(a: PagerEntry, b: PagerEntry): number {
  return (
    (a.resolved?.at ?? 0) - (b.resolved?.at ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// Resolved pages per list read: the server's default, and the view's slice.
export const PAGER_RESOLVED_SLICE = 50;

// 16 hex characters: a new id is checked only against the pages in memory,
// and resolved pages leave memory for the archive, so the id itself has to
// make a collision with an archived page negligible. Older pages keep their
// 8-character ids.
export function generatePagerId(existing?: string[]): string {
  return generateHexId(existing, 8);
}

// An ask: a prompt from an agent to one member, for what the agent
// needs from them to get unblocked (internal-docs/asks-design.md). Only
// open entries exist; a reply, a dismiss or the agent's delete removes
// the entry.
export interface AskEntry {
  id: string;
  // "" on an ask with no agent (task 74e8fc07): a paged ask from the office
  // itself (`office`) or from an app with no message target (`app`). The
  // same "" in memory, in asks.json and in the history, so an older release
  // still loads the file. Read it through askAgentId (server/asks.ts).
  agentId: string;
  // The member the prompt is for: the agent's manager unless the agent named
  // another member with access to its room. Absent only on an office secret
  // request, which is for every office owner (askVisibleTo in server/asks.ts).
  memberUserId?: string;
  // A shared plain ask (task 9461c464, askMemberIds): the other named
  // members, or every member who shows the agent's room, read live.
  otherMemberUserIds?: string[];
  room?: true;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  // Present when the ask is a secret request: the member answers it with
  // the masked form, not a reply. The prompt holds the request's reason.
  secret?: SecretAskRequest;
  // Present when the ask is a sudo request: the member answers it with the
  // password form, not a reply. The prompt holds the request's reason.
  sudo?: SudoAskRequest;
  // Present when the ask is a computer prompt card (task 1557fc23): the
  // companion's first-use prompt of an app, which the member answers with
  // its three answers (asks.computerAnswer), never a reply. Only the office
  // opens and closes it (server/computer-prompts.ts).
  computer?: ComputerAskPrompt;
  // The office page where the member acts, as one of OFFICE_LINK_PATHS
  // (shared/office-links.ts). Never on a secret request.
  link?: string;
  // Answers the member can tap; a tap puts the option in the reply field.
  // Never on a secret request.
  options?: string[];
  // The option the agent recommends, by its text: the card marks it and the
  // reply field starts with it. Only with options.
  recommended?: string;
  // How urgent the agent says the ask is, on the board's scale, so the member
  // can sort and filter the Inbox by it. Never on a secret request.
  priority?: TaskPriority;
  // Chat affordances on the card (server/agent-reference/asks.md): commands
  // for the member's terminal panel, files for the editor card, and files to
  // show: a copy in the agent's files dir made when the ask was made or
  // edited, or a reference to a video or audio file where it is. Never on a
  // secret request.
  commands?: string[];
  editFiles?: FilePayload[];
  readFiles?: AskReadFile[];
  // The member's Run of a command (task c3b91695): the latest run of each
  // command, in the order they ran. An edit that drops a command drops its
  // run. Set by the server only.
  runs?: AskCommandRun[];
  // The agent's session when it opened the ask. The reply note names it when
  // the reply reaches a later session.
  sessionId?: string;
  // A step ask (task c71cb60f): its link is the step's tab, set by the
  // server, and the ask closes itself when the step is done. The agent's
  // edit can replace it with a step of the same kind (task 9e392b0a).
  step?: AskStep;
  // When an edit last replaced the step (task 9e392b0a). The done check
  // reads the ask's age from it, else from createdAt, so an edited step
  // counts only what happens after the edit. Set by the server only.
  stepAt?: number;
  // The app that opened the ask (POST /api/app/asks), by registration, so a
  // later app with the same name never reaches it. agentId is that app's
  // message target when it opened the ask.
  app?: { name: string; createdAt: number };
  // When the member asked the agent to simplify the ask (POST
  // /api/asks/:askId/simplify); cleared by the edit that changes the prompt.
  simplifyRequestedAt?: number;
  // The prompt before the first rewrite a simplify request got, for the
  // card's "Show original". Set by the server, never by an edit.
  originalPrompt?: string;
  // The built-in answer the agent suggests instead of an option (task
  // 1466ea8b): one of ASK_TAGS, which the card preselects on an untouched
  // reply field, and the field's text that goes with it. Never with
  // `recommended`. Any non-empty name loads, so a tag a later release adds
  // cannot fail the file; the card ignores one it does not know.
  recommendedTag?: string;
  recommendedText?: string;
  // The rule the agent suggests for "... and automate" (task 33891b5b):
  // the card starts the automate box with it. Never on an ask that cannot
  // be automated (automateOffered). Task 4898c572: the rule as it would be
  // saved, one instructions line (checked as an instructions-line step's).
  automateText?: string;
  // Where automateText would be saved (task 4898c572): the agent's, its
  // room's or its manager's instructions; absent = the agent's. The target
  // is resolved live (askAutomateRule in server/asks.ts). Only with
  // automateText.
  automateScope?: InstructionsScope;
  // "... and automate" (task 1b4dfa91): the member asked the agent to
  // automate asks like this one. The ask stays open until the member has
  // answered and the rule is settled. Set by the server only.
  automateRequest?: AskAutomateRequest;
  // A reply draft to a messaging contact (task d03a61d8): the text that goes
  // out through `app` when the row's member answers Send. Fixed after
  // create: the agent cannot edit or simplify the ask, only withdraw it.
  // Discord's draft also keeps where it goes (channelId) and what it
  // answers (replyTo). mayHaveGoneOut: a Send started and did not end in
  // a known failure (no answer in time, a restart during the send, or a
  // send that went out before the agent was told), so the reply may have
  // gone out. Set by the server only (tasks 6f8bf5b4, 9bc398c2).
  messaging?: {
    app: string;
    routeId: string;
    text: string;
    channelId?: string;
    replyTo?: string;
    mayHaveGoneOut?: true;
  };
  // A paged ask (task 74e8fc07): an ask with an alarm. Fixed at create.
  page?: AskPage;
  // The office feature that opened the ask, on an ask with no agent: a page
  // about the member's own WhatsApp or Discord link. For that member only.
  office?: AskOfficeSource;
  // An answer on its way to the agent (task 3d7c839e), written before the
  // delivery: what the store does once the agent has it. A server stop
  // before that is settled at boot from the agent's chat and queue. Set by
  // the server only, never sent to a client.
  answering?: AskAnswering;
}

// The answer an ask waits on. `id` is the answer's id, on its message's
// AskRef (`answerId`); `then` the store change it makes once the agent has
// it.
export interface AskAnswering {
  id: string;
  at: number;
  then: AskAnswerStep;
}

// What an answer the agent has does to its ask. `close`: a reply, dismiss
// or postpone (also a messaging draft's answer and a run's answer).
// `automate`: "... and automate" keeps the ask open (markAutomate).
// `simplify`: a rewrite request marks it (requestSimplify), and with
// `automate` also keeps its rule (markAutomate, no answer). `simplifyUndo`:
// the rewrite request is withdrawn (cancelSimplify).
export type AskAnswerStep =
  | { kind: "close"; how: AskCloseInput }
  | {
      kind: "automate";
      byUserId?: string;
      words: string;
      answer?: Omit<AskAutomateAnswer, "at">;
    }
  | { kind: "simplify"; byUserId?: string; words?: string; automate?: string }
  | { kind: "simplifyUndo"; byUserId?: string };

// An ask's automate request (task 1b4dfa91). `words`: the member's words
// for the rule, "" when the agent proposes it. `answer`: the member's answer,
// already sent to the agent; with it the ask is at its rule stage, where only
// the rule (an instructions-line step the agent adds) is open.
export interface AskAutomateRequest {
  at: number;
  byUserId?: string;
  words: string;
  answer?: AskAutomateAnswer;
}

export interface AskAutomateAnswer {
  outcome: "replied" | "dismissed" | "postponed";
  // The member's words as the agent got them; absent on a bare dismiss or
  // postpone.
  text?: string;
  at: number;
}

// The office itself as an ask's source (task 74e8fc07). `feature` is any
// non-empty name, so a feature a later release adds still loads.
export interface AskOfficeSource {
  feature: string;
  // The feature's display name, for the card and the page's footer.
  name: string;
}

// The alarm of a paged ask. While it rings, the pager delivery engines send
// and repeat it to each recipient on their own pager settings; an ack stops
// the repeats and keeps the ask open; the close sends "resolved".
export interface AskPage {
  state: "ringing" | "acked";
  // Who acked and when: only with state "acked".
  ackedByUserId?: string;
  ackedAt?: number;
  // The source's dedupe key: a re-raise with it edits this ask while it is
  // open. Never on a wire.
  key?: string;
  // The id the compat pager routes name it by: 16 hex at create, the old
  // page id on a migrated page. A load gives one to a paged ask that has
  // none. Each id given is also a row of the history's page index.
  pageId?: string;
  // Each keyed re-raise adds one; absent = 1. Never on a wire.
  raiseCount?: number;
  // The last raise; absent = the ask's createdAt. Never on a wire.
  lastRaisedAt?: number;
  // One send record per recipient, by user id: the members the ask was for
  // at create. The set is fixed; never on a wire.
  delivery: Record<string, PagerDelivery>;
}

// A paged ask's alarm as a route sends it: who acked by username, null when
// gone; never the send records.
export interface AskPageWire {
  state: AskPage["state"];
  pageId?: string;
  ackedBy?: string | null;
  ackedAt?: number;
}

// A file an ask shows. A copy is an Attachment in the agent's files dir. A
// reference (a video or audio file) has `path`, the absolute location it is
// served from by GET /api/asks/:askId/files/:filename; its filename is a
// fresh name with the original extension, never in the files dir.
export type AskReadFile = Attachment & { path?: string };

// One Run of an ask's command (POST /api/asks/:askId/run): the command as
// the card showed it, in the agent's terminal environment, with no input and
// no terminal. `output` is the last characters of stdout and stderr, secrets
// masked. "lost": the server restarted during the run.
export interface AskCommandRun {
  command: string;
  // The member who tapped Run.
  by: string;
  startedAt: number;
  state: "running" | "done" | "lost";
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: true;
  durationMs?: number;
  output?: string;
}

// An ask as a route or push sends it: the opening session stays server-side.
// `members`: everyone it is for now, by name (always sent by the server).
export type AskMemberWire = Omit<AskEntry, "sessionId" | "page"> & {
  members?: string[];
  page?: AskPageWire;
  // A page asking to re-enable an expired sign-in link (task 1492af52): the
  // link the card's Re-enable button extends. Derived from the page key,
  // never stored.
  signInLinkRenewal?: { tokenPrefix: string };
  // An unknown-email card (task 3be8a01f part 4): its buttons, derived from
  // the page key. The address is not on any ask wire; an owner's browser
  // reads it from GET /api/unknown-email-cards/:askId.
  unknownEmailCard?: true;
  // The agent's suggested rule as the card offers it with the answer (task
  // 4898c572): where it would be saved now, and the names of the ask's
  // members who may change those instructions. Derived, never stored.
  automateRule?: AskAutomateRuleWire;
};

// AskMemberWire.automateRule (task 4898c572). The line is the ask's
// automateText.
export interface AskAutomateRuleWire {
  scope: InstructionsScope;
  targetId: string;
  savers: string[];
}

// The rule an answer saves with it (task 4898c572), as the card showed it:
// the body field `rule` of reply, dismiss and postpone.
export interface AskRuleSave {
  scope: InstructionsScope;
  targetId: string;
  line: string;
}

// How an ask closed (task ff590b5e). The record of each closed ask is kept in
// office.sqlite (server/ask-history.ts).
export const ASK_OUTCOMES = [
  // The member's reply and a dismiss.
  "replied",
  "dismissed",
  // An ask filed as a task: older records only (the route went in task
  // e7728a51).
  "filed",
  // The member put the ask off (task 1466ea8b); the agent asks again later.
  "postponed",
  // The agent's delete.
  "withdrawn",
  // A step ask closed itself: its step is done.
  "done",
  // A secret request: saved or declined. The record never holds the value.
  "saved",
  "declined",
  // A sudo request (task 43a28eed): run (sudo started the command), or
  // closed after sudo refused every attempt. Declined is "declined".
  "ran",
  "refused",
  // The agent went (a kill or a delete).
  "agent_removed",
  // A computer prompt card (task 1557fc23): the prompt settled, at the
  // computer or on the card (`answer` is session, always or deny; byUserId
  // only on the card); its card time ran out (the prompt at the computer
  // stays); or the computer's companion disconnected.
  "computer_answered",
  "computer_expired",
  "computer_offline",
] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];

// The close as a store caller gives it; the store stamps the time.
export interface AskCloseInput {
  outcome: AskOutcome;
  // The member who answered: a reply, dismiss, postpone, save or decline.
  byUserId?: string;
  // The member's words as the agent got them: the reply text, or the reason
  // or note typed with a dismiss or a postpone.
  answer?: string;
  // The app that withdrew the ask; absent when the agent did.
  app?: string;
  // The member also asked the agent to automate asks like this one (task
  // 33891b5b): their words for the rule, "" when the agent proposes it.
  automate?: string;
  // The instructions line the member saved for it (task 1b4dfa91): only
  // when the rule was saved.
  rule?: string;
}
export interface AskClosure extends AskCloseInput {
  at: number;
  // The task a filed ask became, in older records only: nothing files an
  // ask as a task any more (task e7728a51).
  taskId?: string;
}

// The fields an ask's edit can change (task 62aa552f).
export const ASK_EDITABLE_KEYS = [
  "prompt",
  "link",
  "options",
  "recommended",
  "recommendedTag",
  "recommendedText",
  "automateText",
  "automateScope",
  "priority",
  "commands",
  "editFiles",
  "readFiles",
] as const satisfies readonly (keyof AskEntry)[];
export type AskEditableKey = (typeof ASK_EDITABLE_KEYS)[number];

// What happened to an ask before it closed, kept with its history record
// (server/ask-history.ts). The close itself is the record's closure.
export type AskEvent =
  // The ask as it was opened: every editable field it had.
  | { kind: "created"; at: number; ask: Pick<AskEntry, AskEditableKey> }
  // Each field the edit changed, with its value before the edit: null when
  // the ask did not have it. `app` names the app that edited, `byUserId` the
  // member who changed the priority on the card (task a3c2da07); absent
  // when the agent did.
  | {
      kind: "edited";
      at: number;
      app?: string;
      byUserId?: string;
      // The office feature that re-raised its paged ask (task 74e8fc07).
      office?: string;
      // `step`: the rule step the edit added or replaced (task 33891b5b).
      before: { [K in AskEditableKey]?: AskEntry[K] | null } & {
        step?: AskStep | null;
      };
    }
  // The member asked the agent to rewrite the ask; `text` is what they
  // asked for, absent on a bare simplify request.
  // `automate`: a "Rewrite and automate" (task 33891b5b), as on a closure.
  | {
      kind: "simplify_requested";
      at: number;
      byUserId?: string;
      text?: string;
      automate?: string;
    }
  // The member withdrew the simplify request before the rewrite.
  | { kind: "simplify_withdrawn"; at: number; byUserId?: string }
  // A member acked a paged ask: its alarm stopped, the ask stays open.
  | { kind: "acked"; at: number; byUserId: string }
  // The member answered with "... and automate" (task 1b4dfa91): the answer
  // went to the agent, and the ask stays open for the rule.
  | {
      kind: "answered";
      at: number;
      byUserId?: string;
      outcome: AskAutomateAnswer["outcome"];
      answer?: string;
      automate: string;
    }
  // The member took their queued answer back (task de3b773c): a closed ask
  // is open again, or an answered rule stage is back at its question.
  | { kind: "reopened"; at: number; byUserId?: string };

// An entry of an agent's ask log (task 302e7ea4): every event of an ask, the
// close included, as it happens.
export type AskLogEvent = AskEvent | ({ kind: "closed" } & AskClosure);

// The member message text of a bare dismiss. The chat shows it translated
// from the entry's metadata; the agent reads these words.
export const ASK_DISMISSED_TEXT = "Dismissed";

// The member message text of an ask filed as a task without a typed note.
// Nothing sends it any more (task e7728a51); it stays so the chat still
// shows older entries translated.
export const ASK_FILED_TEXT = "Not now; filed as a task";

// The member message text of a simplify request. The chat shows it
// translated from the entry's metadata; the agent reads these words.
export const ASK_SIMPLIFY_TEXT =
  "Rewrite this ask in plain words: what I must decide or do, and your pick, in at most two sentences, without internal names or ids. Edit it in place; do not open a new ask.";

// The member message text of a bare postpone (task 1466ea8b). The chat shows
// it translated from the entry's metadata; the agent reads these words.
export const ASK_POSTPONED_TEXT = "Not now";

// The built-in answers a member can tag a reply with (task 1466ea8b), and
// the agent can recommend (AskEntry.recommendedTag).
export const ASK_TAGS = ["dismiss", "postpone", "rewrite"] as const;
export type AskTag = (typeof ASK_TAGS)[number];

// Whether an answer to the ask may carry "... and automate", and the ask its
// automateText (task 33891b5b): only an ask the agent could decide alone next
// time. Not an app's ask, a messaging draft, an ask with no agent, a step ask
// (only the member can do it), a secret or a sudo request, or a computer
// prompt card.
export function automateOffered(
  entry: Pick<
    AskEntry,
    "agentId" | "app" | "messaging" | "step" | "secret" | "sudo" | "computer"
  >,
): boolean {
  return (
    entry.agentId !== "" &&
    !entry.app &&
    !entry.messaging &&
    !entry.step &&
    !entry.secret &&
    !entry.sudo &&
    !entry.computer
  );
}

// The member message text that withdraws a simplify request. The chat shows
// it translated from the entry's metadata; the agent reads these words.
export const ASK_SIMPLIFY_UNDO_TEXT =
  "Never mind: leave this ask as it is. Do not rewrite it.";

// The ask a member message answers. Rides on the queued item and on the
// user_message log entry's metadata (`ask`), where the chat draws the
// link back to the agent's "Create ask" card.
export interface AskRef {
  id: string;
  prompt: string;
  dismissed?: boolean;
  // The member asked the agent to simplify the ask, which stays open.
  simplify?: boolean;
  // The member withdrew that request; the ask stays open as it is.
  simplifyUndone?: boolean;
  // The member put the ask off; it is closed (task 1466ea8b).
  postponed?: boolean;
  // The task the member filed the ask as, instead of an answer: older chat
  // entries only (task e7728a51).
  taskId?: string;
  sessionId?: string;
  // The ask's options and the one the agent recommended, when it had them,
  // so the chat can show the answered ask in full.
  options?: string[];
  recommended?: string;
  // The app that opened the ask, when an app did.
  app?: { name: string };
  // On a messaging reply draft, its app (task 125f2606), so the chat draws
  // the draft as the card does.
  messagingApp?: string;
  // "... and automate" (task 33891b5b): the member's words for the rule,
  // "" when the agent proposes it.
  automate?: string;
  // At the rule stage (task 1b4dfa91): a rewrite request asks for a change
  // of the proposed rule, this line; a dismiss says the rule is not wanted.
  ruleChange?: string;
  ruleDeclined?: boolean;
  // The agent's suggested rule, saved with this answer (task 4898c572).
  ruleSaved?: { scope: InstructionsScope; line: string };
  // The answer's id (task 3d7c839e): the ask's `answering.id` while the
  // store waits on it, so a boot finds this message in the chat or queue.
  answerId?: string;
}

export function generateAskId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateCronjobId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateCronjobRunId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateUserId(existing?: string[]): string {
  return generateHexId(existing);
}

// An app is a web app an agent built and handed to isomux to run. Like a
// cronjob it is a thing isomux runs that is NOT an agent; unlike a cronjob it
// outlives the agent that made it, because it belongs to the USER (design doc
// section 3). See internal-docs/agent-apps-design.md.
//
// There is no separate id: the NAME is the key. A name is bound to one app for
// that app's whole life and there is no verb that changes it, so a second
// identifier would be dead weight and one more thing to disagree with itself.
// Everything derived from a name (the data directory, and the unit name once a
// supervisor exists) therefore has a stable value for as long as the app lives.
// Deleting an app frees the name for the next one.
export interface AppRecord {
  // Hostname label, unique across LIVE apps. Lowercase [a-z0-9-], never
  // starting or ending with a hyphen, at most 63 chars (one DNS label), so it
  // can become a hostname later without changing.
  name: string;
  // The lineage's stable hostname label and its historical label generation.
  // New lineages use the bare name at generation 1. Existing generated labels
  // remain unchanged across upgrades and later reuse, so a rollback cannot
  // move a wanted URL.
  hostLabel: string;
  hostGen: number;
  // Allocated by isomux at registration and fixed for the app's whole life:
  // moving a live app's port would break every bookmark pointing at it. A
  // deleted app's port returns to the pool.
  port: number;
  // Start command and working directory, stored verbatim / resolved. Whether
  // the command actually runs is the supervisor's problem, not the registry's.
  command: string;
  cwd: string; // absolute, verified to exist at registration
  description?: string;
  // The most memory (MiB) and CPU (cores) the app may use, as its agent stated
  // them. Absent on an app registered before apps stated them: no CPU limit,
  // and a memory limit that follows the server's size (server/app-resources.ts).
  memoryMb?: number;
  cpus?: number;
  // Absolute path isomux created and handed over, so app state lands somewhere
  // known (and inside the backup set) instead of wherever the agent felt like
  // writing. Derived from the name, and always empty at registration: deleting
  // an app keeps its data by setting the directory aside, so a later app of the
  // same name never inherits it.
  dataDir: string;
  // OWNER: the user the app belongs to - for an agent caller, its manager. The
  // app survives the agent, so ownership can never be the agent.
  userId: string | null;
  username: string | null; // display snapshot of the owner (can go stale)
  // The assigned creator; PATCH can move the app to another live agent. Its
  // room grants visibility. Older records also use this id as the message
  // target when messageTargetAgentId is absent.
  createdBy: string;
  createdByAgentId?: string;
  // Where POST /api/app/message delivers. Older records omit this and fall
  // back to createdByAgentId, so the first deployment needs no migration.
  messageTargetAgentId?: string;
  createdAt: number;
  // When the app's thumbnail was last uploaded. Absent means no thumbnail. The
  // image itself lives beside the registry, and GET /api/apps/:name/thumbnail
  // serves it; the time doubles as the cache key in that URL.
  thumbnailUpdatedAt?: number;
  // Set by a member to move a stopped app out of the way. Starting the app
  // clears it.
  archived?: boolean;
  // Whether a member or agent last asked the app to run: registration,
  // start and restart set it, stop and archive clear it. A boot that finds
  // no unit for the app (a restore onto a new box) starts it when it is
  // true (server/app-run-intent.ts). Absent on a record from before it
  // existed, until the boot seeds it. Not on the wire.
  shouldRun?: boolean;
}

// What an app is doing. The registry persists NO state field: a stored
// "running" is a lie the moment the box reboots, so state is DERIVED at read
// time, by asking systemd.
//
// `unknown` is not a synonym for `stopped`, and the difference is the point of
// having it: `stopped` means systemd is holding the app still on purpose, while
// `unknown` means there is no unit at all, or systemd could not be asked. One
// of those is a state somebody chose and the other is a fault.
export type AppState =
  "running" | "starting" | "stopped" | "failed" | "unknown";

// The app reached its memory limit. `stopped`: its last stop was for that.
// Otherwise it runs, and has waited `stalledSeconds` for memory since it
// started: at its limit an app often gets very slow and is not stopped.
export type AppMemoryLimitHit =
  | { limitMb: number; stopped: true }
  | { limitMb: number; stopped: false; stalledSeconds: number };

// An app as it goes over the wire: the record plus what only the supervisor
// knows. Its canonical home is here rather than contract-shapes.ts because
// ServerMessage carries it (app_upserted), and contract-shapes.ts imports from
// this module - the same reason UserPublicWire lives here.
export interface AppWire extends AppRecord {
  state: AppState;
  // AUTOMATIC restarts since the app was last activated (systemd's NRestarts).
  // A number climbing on its own is the signal that an app is crash-looping
  // rather than serving. It resets when the app is stopped and started again,
  // which is the honest scope rather than a lifetime total: an explicit restart
  // is a new activation, and counting across one would report a fixed app as
  // still broken.
  restartCount: number;
  // Why the last install or start attempt failed, when one did, and for a
  // failed app, the process outside the app that holds its port (read at each
  // request). Absent means no attempt has failed since isomux started and no
  // such process was found.
  //
  // It exists because registering an app answers 201 even when the app does not
  // come up - the registration really did happen, and a 500 would invite a
  // retry that can only ever be told the name is taken. That leaves `state` as
  // the only signal, and `state` cannot say WHY. An agent has no access to the
  // server log, and a failure to install the unit at all happens before there
  // is anything in journald to read, so without this the reason is invisible
  // to the API's main consumer.
  //
  // In memory only, so it does not survive an isomux restart. That is the
  // honest scope: it describes an attempt this process made, and after a
  // restart `state` still tells the truth while the next attempt regenerates
  // the reason.
  startError?: string;
  // Absent: no sign that the app reached its memory limit.
  memoryLimitHit?: AppMemoryLimitHit;
  // The app's address for members: an office path that shows the app with its
  // shared chat. Absent without an app domain or for reserved names.
  shortUrl?: string;
  // The app's direct address, on its own host, when the office has app
  // hostnames at all. Derived from the office's public origin and the app's
  // issued LABEL (never its name, which is reusable), and never stored -
  // present exactly when a URL exists, absent otherwise, the same rule the
  // app's own ISOMUX_APP_URL follows.
  url?: string;
  // When the office last asked open app widgets to reload the app (the reload
  // route, or a verb that ran a new process). In memory: null after an office
  // restart, so a restart reloads nothing. Absent: no request since then.
  reloadRequestedAt?: number;
}

// The launch-only projection returned to a room-derived viewer who may open
// an app but may not manage it. Process arguments and filesystem paths stay on
// AppWire, which is returned only to the app owner and office owners.
export interface AppViewerWire {
  name: string;
  port: number;
  description?: string;
  userId: string | null;
  username: string | null;
  createdByAgentId: string;
  createdAt: number;
  state: AppState;
  restartCount: number;
  // See AppWire: shortUrl is the address for members, url the direct one.
  shortUrl?: string;
  url?: string;
  thumbnailUpdatedAt?: number;
  archived?: boolean;
  reloadRequestedAt?: number;
  canManage: false;
}

export type AppListWire = (AppWire & { canManage?: true }) | AppViewerWire;

// Cronjobs are scheduled SDK sessions. They are NOT agents - no desk, no room,
// no persistent identity. Each scheduled fire creates a fresh session whose
// transcript becomes a "run" row, or, for a job with an agent target, sends
// the prompt to that agent as a message.

// The shortest interval schedule, in minutes.
export const MIN_INTERVAL_MINUTES = 5;

// A clock schedule's `timeZone` is the IANA zone its hour and minute are in:
// the zone of the member or agent that set the time (task 2f7ee072). Absent:
// the server's local zone.
export type Schedule =
  | { type: "daily"; hour: number; minute: number; timeZone?: string }
  | {
      type: "weekly";
      weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6;
      hour: number;
      minute: number;
      timeZone?: string;
    }
  | { type: "interval"; minutes: number }
  // Day 1-31 of each month. In a shorter month, a day past its end runs on the
  // month's last day.
  | {
      type: "monthly";
      day: number;
      hour: number;
      minute: number;
      timeZone?: string;
    }
  // No clock: the job runs only from Run now and from webhooks.
  | { type: "none" };

// Permission modes available for cronjobs. Subset of each backend's full set:
// modes that block on human approval would hang forever in an unattended run.
//   Claude: "bypassPermissions" (auto-allow all)
//   Codex:  "never" (no approval prompts; pairs with the sandbox setting)
// agentType selects which subset is legal at validation time.
//
// Note: Claude's "auto" mode IS NOT supported for cron. With the Backend
// abstraction in place, ClaudeSession always installs `canUseTool`, which
// routes approval decisions through the agent /resolve mechanism - cron
// has no resolver, so an "auto" classifier mismatch would hang the run
// until the 30-minute hard timeout. Legacy cronjobs persisted with
// `permissionMode: "auto"` get coerced to `bypassPermissions` on load.
export type CronjobPermissionMode = "bypassPermissions" | "never";

// modelFamily is typed as `string` across all backends: Claude uses ModelFamily
// slugs, Codex uses app-server model ids, and OpenCode uses provider/model ids.
// Validation happens server-side per agentType.
export type CronjobModel = string;

// Where a fire goes. Absent on a job = a fresh session (the only kind before
// targets existed). An agent target sends the prompt to that agent as a
// message from the schedule; no session runs.
export type CronjobTarget = { kind: "agent"; agentId: string };

// The longest command a command job may carry.
export const CRONJOB_COMMAND_MAX = 8000;

export interface Cronjob {
  id: string; // 8-char hex
  name: string; // free text, not unique
  schedule: Schedule;
  prompt: string; // first user message at each fire
  target?: CronjobTarget;
  // A command job (task ab6851f2): each fire runs this shell command in cwd,
  // with no model, and messages the target agent only when the command
  // prints something, exits non-zero, times out or cannot start. Set only
  // together with an agent target; prompt, when not empty, heads the message.
  command?: string;
  cwd: string;
  agentType: AgentBackendType;
  modelFamily: CronjobModel;
  effort: EffortLevel;
  permissionMode: CronjobPermissionMode;
  codexSandbox?: CodexSandboxMode; // Codex only; undefined → backend default
  enabled: boolean;
  createdBy: string; // Actor that created the record (agent name or user name)
  // The agent that created the job, when an agent did. A manager transfer
  // moves the job with this agent (task 6a9deaba). Absent on jobs a member
  // made and on jobs made before the field existed.
  createdByAgentId?: string;
  // Identity reference used for per-user env at fire time. `username` is a
  // display snapshot that can go stale across renames; `userId` is the
  // stable handle for env / ownership lookups. Both null for legacy
  // unowned cronjobs.
  userId: string | null;
  username: string | null; // Human member this record is on behalf of
  // The room whose members may see this job. Absent = no room: the maker and
  // office owners only. Records written before rooms carried no roomId and
  // load as no room.
  roomId?: string;
  createdAt: number;
  lastFireAt: number | null;
  // null exactly when the schedule is "none".
  nextFireAt: number | null;
  // A run stopped by a usage limit that resets at this time: the next
  // scheduled fire is the first slot at or after it (task 420faed7). Dropped
  // at a fire at or after it, and when a member changes the schedule or
  // turns the job on.
  limitWaitUntil?: number;
}

// A cronjob as its viewer receives it. canManage is the run/edit/delete
// authority, which read access alone never grants.
export type CronjobListWire = Cronjob & { canManage: boolean };

export type CronjobRunStatus =
  "running" | "completed" | "failed" | "timed_out" | "skipped";
export type CronjobRunTrigger = "scheduled" | "manual" | "webhook";

export interface CronjobRun {
  id: string; // 8-char hex
  cronjobId: string;
  cronjobName: string; // denormalized so deleted-cronjob runs still display
  trigger: CronjobRunTrigger;
  // A scheduled row (a run or a skip): the job's nextFireAt that the tick
  // fired. The boot skips a slot that has its row (startCronjobScheduler).
  slotAt?: number;
  status: CronjobRunStatus;
  startedAt: number;
  endedAt: number | null;
  errorReason: string | null;
  // errorReason as a catalog message, for each reader's language. Absent
  // when the reason is plain text, and on rows written before it existed.
  errorReasonMessage?: LogPart[];
  promptSnapshot: string;
  agentTypeSnapshot: AgentBackendType;
  modelFamilySnapshot: CronjobModel;
  effortSnapshot: EffortLevel;
  cwdSnapshot: string;
  permissionModeSnapshot: CronjobPermissionMode;
  codexSandboxSnapshot?: CodexSandboxMode;
  rootSessionId: string; // first session id created at fire time
  // Leaf of the fork chain - equals rootSessionId for un-forked runs. Tracked
  // separately from rootSessionId so loadRunLogWithAncestors can walk back from
  // the leaf when the user has edited a message and forked. Optional for
  // backwards compatibility with runs persisted before resume support landed.
  currentSessionId?: string;
  previewText: string; // last assistant text block, truncated ~120 chars
  // Set on manual fires only (run_cronjob_now) - captures the user that
  // triggered the run so the UI can show "Manually triggered by Nil".
  // Scheduled fires leave this undefined.
  triggeredBy?: string;
  // Set on webhook fires only: the hook and the delivery row that started
  // the run.
  webhook?: { webhookId: string; webhookName: string; deliveryRowId: string };
  // Set on a fire of an agent-target job: the agent and its name at fire time.
  // Such a run has no session and no transcript.
  targetAgentSnapshot?: { agentId: string; agentName: string };
  // Set on a fire of a command job: the command, and its result once it
  // ended (absent when it could not start).
  commandSnapshot?: string;
  commandResult?: CronjobCommandResult;
}

// How a command job's command ended. output is the tail of stdout and
// stderr, escape codes removed and secrets masked.
export interface CronjobCommandResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
}

// Whether a job runs a process in its folder: a session job, or a command
// job. A job that only messages an agent does not. Every folder, mode and
// pack check of a schedule reads this.
export function runsInFolder(
  job: Pick<Cronjob, "target" | "command">,
): boolean {
  return !job.target || job.command !== undefined;
}

// Cronjob runs piggy-back on the LogEntry.agentId routing by using a
// "cronrun-<runId>" prefix as a synthetic stream id. Entries written for a run
// carry this in `agentId` so the existing client-side Map<streamId, entries>
// routing works unchanged.
export function cronjobRunStreamId(runId: string): string {
  return `cronrun-${runId}`;
}

// How a webhook checks a delivery's signature. Both are an HMAC-SHA256 of the
// raw body; github-hmac-sha256 reads X-Hub-Signature-256, hmac-sha256 reads the
// header the hook names. See internal-docs/webhooks-design.md section 1.
export type WebhookScheme = "github-hmac-sha256" | "hmac-sha256";

// One rule of a webhook. The first rule that matches a delivery wins.
// `event` is an exact event name or "*". `match` maps a dotted payload path to
// the exact string it must have. `args` maps a name to a template whose
// rendered value reaches the target as an opaque string.
export interface WebhookRule {
  event: string;
  match?: Record<string, string>;
  args?: Record<string, string>;
}

// Where a matched delivery goes. The note is the hook owner's text: one line,
// no angle brackets.
export type WebhookTarget =
  | { kind: "agent"; agentId: string; note?: string }
  | { kind: "cronjob"; cronjobId: string };

// A registered webhook. The secret is not here: it lives only in
// webhooks/secrets.json, so no read of a record can return it. See
// internal-docs/webhooks-design.md section 2.
export interface WebhookRecord {
  // "wh_" + 16 hex characters. Not a secret, but not guessable.
  id: string;
  name: string;
  scheme: WebhookScheme;
  // hmac-sha256 only; null for github-hmac-sha256.
  signatureHeader: string | null;
  eventHeader: string | null;
  deliveryHeader: string | null;
  rules: WebhookRule[];
  target: WebhookTarget;
  enabled: boolean;
  // OWNER: the caller's user; for an agent caller, its manager. Never null:
  // create requires an owning user.
  userId: string;
  username: string | null;
  createdBy: string;
  createdByAgentId?: string;
  createdAt: number;
}

export type WebhookDeliveryOutcome =
  | "pending"
  | "ping"
  | "bad_payload"
  | "no_match"
  | "dispatch_limited"
  | "target_unavailable"
  | "dispatched";

// One row of a hook's delivery log (design section 6). The payload is never
// stored.
export interface WebhookDelivery {
  id: string;
  receivedAt: number;
  event: string;
  deliveryId: string;
  bodyHash: string;
  bodySize: number;
  outcome: WebhookDeliveryOutcome;
  attempts: number;
  duplicates: number;
  lastSeenAt: number;
  status: number;
  ruleIndex: number | null;
  args: Record<string, string> | null;
  target:
    | { kind: "agent"; agentId: string }
    | { kind: "cronjob"; cronjobId: string; runId?: string }
    | null;
  detail: string | null;
}

// Rejections before the signature check. They raise a counter and never write
// a delivery row.
export type WebhookCounterReason =
  | "disabled"
  | "method"
  | "secret_missing"
  | "rate_limited"
  | "body_too_large"
  | "bad_signature";

// A record as the API returns it. It never carries the secret.
export interface WebhookWire extends WebhookRecord {
  url: string;
  // "missing" after a restore: backups hold no secrets.
  secretState: "set" | "missing";
  counters: Partial<
    Record<WebhookCounterReason, { count: number; lastAt: number }>
  >;
  countersSince: number;
  lastDelivery: { outcome: WebhookDeliveryOutcome; receivedAt: number } | null;
}

// A clock time names its zone when it has one (task 2f7ee072).
export function humanizeSchedule(s: Schedule): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  const time = (c: { hour: number; minute: number; timeZone?: string }) =>
    `${pad(c.hour)}:${pad(c.minute)}${c.timeZone ? ` ${c.timeZone}` : ""}`;
  if (s.type === "daily") return `Daily at ${time(s)}`;
  if (s.type === "weekly") {
    const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `Weekly ${weekdays[s.weekday]} at ${time(s)}`;
  }
  if (s.type === "monthly") return `Monthly on day ${s.day} at ${time(s)}`;
  if (s.type === "none") return "On demand";
  if (s.minutes < 60) return `Every ${s.minutes}m`;
  if (s.minutes % 60 === 0) return `Every ${s.minutes / 60}h`;
  return `Every ${Math.floor(s.minutes / 60)}h${s.minutes % 60}m`;
}

const VALID_STATUSES = new Set<TaskStatus>([
  "open",
  "in_progress",
  "done",
  "obsolete",
]);
const VALID_PRIORITIES = new Set<TaskPriority>(["P0", "P1", "P2", "P3", "P4"]);

export function isValidStatus(s: unknown): s is TaskStatus {
  return typeof s === "string" && VALID_STATUSES.has(s as TaskStatus);
}

export function isValidPriority(p: unknown): p is TaskPriority {
  return typeof p === "string" && VALID_PRIORITIES.has(p as TaskPriority);
}

export interface SessionInfo {
  sessionId: string;
  lastModified: number;
  topic: string | null;
  // Short first-user-message preview used when a generated topic is absent.
  // Optional for sessions persisted before this metadata was introduced.
  firstUserMessage?: string | null;
  // The cwd this session runs in. Source of truth is per-session metadata
  // (sessions.json); the agent's own cwd is just a denormalized mirror of the
  // active session's cwd. Optional/null for legacy sessions persisted before
  // per-session cwd existed - callers fall back to the agent cwd then.
  cwd?: string | null;
  // The engine + model this session runs under. Source of truth is per-session
  // metadata (sessions.json). null for legacy sessions persisted before
  // per-session engine existed - the resume picker omits the badge then.
  // Selecting a session whose engine differs from the agent's current one flips
  // the agent to that engine; agentType is thus a projection of the live session.
  agentType?: AgentBackendType | null;
  modelFamily?: string | null;
  branched?: boolean; // true if another session was forked from this one
  forked?: boolean; // true if this session is a fork (was created by editing a message)
  // The conversation summary paragraph; null when the session has none.
  summary?: string | null;
}

export type SkillOrigin = "user" | "project" | "plugin" | "isomux" | "claude";
export interface SkillInfo {
  name: string;
  origin: SkillOrigin;
  description?: string;
  /**
   * Marks this entry as an alias of another skill. The other skill is the
   * canonical name (typically the on-disk directory name); this one is a
   * friendlier alias declared via SKILL.md frontmatter. /help groups
   * canonicals + aliases so the user sees a single line per skill.
   */
  aliasFor?: string;
}

// Office-level settings. envFile is a boot-migration marker for old installs;
// new writes use the managed office environment.
export interface OfficeSettings {
  prompt: string | null;
  envFile: string | null;
  name: string | null;
}

// Office settings as PROJECTED to the wire (full_state.office / the all-audience
// office_settings_updated): envFile is owner-only, so it is OMITTED for member
// recipients and never rides the all-audience
// office_settings_updated. Owner full_state carries it; members never see it.
export interface OfficeWire {
  prompt: string | null;
  name: string | null;
  envFile?: string | null;
}

// Maximum number of revive chips offered in the spawn menu. Applied
// server-side after ACL filtering and on the client when merging diff
// events into state - shared so the two never drift.
export const KILLED_AGENT_CHIP_CAP = 12;

// Largest file a member or agent can upload, checked by the browser and the server.
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

// Summary of a killed agent shown as a "revive" chip in the spawn menu.
// Carries only what the chip needs to render + the id + lastRoomId for
// ACL filtering on the wire (cwd/customInstructions stay server-side and
// are loaded from agent-history at revive time). Sorted by killedAt desc
// in the UI; the server applies per-session ACL filtering before sending.
export interface KilledAgentSummary {
  id: string;
  name: string;
  agentType: AgentBackendType;
  lastRoomId: string;
  lastRoomName: string;
  topic: string | null;
  killedAt: number; // ms timestamp
}

// A room with stable ID, display name, and per-room config.
// Access control lives entirely in `UserRecord.allowedRooms` - the
// create-room handler adds the new roomId to the creator's list and
// to every current owner's list, regardless of the creator's role.
// There is no per-room "private" flag; "private to creator + owners"
// is an emergent behavior of who's been added to which user's
// allowedRooms at creation time. Members other than the creator are
// not auto-added; an owner has to grant them through the Allowed
// Rooms editor.
export type RoomType = "office" | "lobby";

export function ordinaryRooms<T extends { type?: RoomType }>(
  rooms: readonly T[],
): T[] {
  return rooms.filter((room) => room.type !== "lobby");
}

export interface RoomWire {
  type?: RoomType; // absent on older records means office
  id: string; // 8-char hex, stable
  name: string; // display name
  prompt: string | null;
  // Derived from the room type: false only for the lobby. Any other room can
  // close when empty. Never persisted.
  canCloseWhenEmpty: boolean;
  // The pet this room keeps. Optional, and absent means exactly what null
  // means: nobody has chosen, so the room draws DEFAULT_ROOM_PET. Optional
  // rather than required because a room record written before the picker
  // existed has no such key, and because every RoomWire built anywhere would
  // otherwise have to name a field that carries no information when unset.
  // Persisted with the room like `name` and `prompt`, and carried here so every
  // client draws the same animal.
  pet?: RoomPet | null;
  // The look this room is drawn in. Absent means exactly what null means: the
  // office, which is what every room drew before skins existed, so no record
  // written before them has to be rewritten. Only office-type rooms take one -
  // the lobby has its own scene. Persisted with the room like `pet`.
  skin?: RoomSkin | null;
  // The decorations members picked on top of the skin, which is the preset:
  // only the slots somebody picked, so absent (or null) draws the preset
  // exactly as before this field existed. Persisted with the room like `skin`.
  decor?: RoomDecor | null;
  // The folder new agents in this room start in: an absolute or "~"-rooted
  // path, stored as typed. Absent means exactly what null means: no folder, so
  // a new agent starts in "~" as before the setting existed. Persisted with the
  // room like `decor`.
  cwd?: string | null;
}

// Per-user record stored server-side in ~/.isomux/users.json. Keyed by
// `id` (stable hex) since the V2 identity-id migration; display name lives
// in the `name` field and can be renamed without breaking sessions/agents/
// cronjobs that reference the user via id.
//
// Both notifRooms and allowedRooms are strict string[] - no "all"
// sentinel. New users get an explicit snapshot of the rooms they're
// allowed to see at creation time; the create_room handler appends
// new room ids to the right users' lists as the office evolves.
export type NotifRoomsSetting = string[];

export type UserRole = "owner" | "member";

export interface UserRecord {
  id: string; // stable 8-char hex; the storage key in users.json
  name: string; // display case, e.g. "Nil"; case-insensitively unique
  notifRooms: NotifRoomsSetting;
  createdAt: number;
  role: UserRole; // app-level role; owner can invite users, revoke sessions, and set per-user room access
  // Visual identity for the live-avatars feature. avatarColor is a hex
  // string ("#rrggbb"); avatarVariant picks one of the 8 ghost shapes in
  // shared/avatar.ts → GHOST_VARIANTS. Defaults are filled in at read
  // time in server/users.ts (hash-derived color, "classic" variant) so
  // legacy records without these fields render correctly. Editable
  // through update_user.
  avatarColor: string;
  avatarVariant: GhostVariant;
  // Member room-access GRANTS - strict string[] of roomIds a member
  // may access. ACCESS is rule-based: OWNERS reach every room by rule and IGNORE
  // this field (it is [] for an owner post-migration); members access exactly
  // the rooms granted here. No "all" sentinel. New members default to `[]` until
  // an owner grants access (users.setAccess, owner-only) or they create their
  // own room (the creator gets a grant). There is NO create_room owner fan-out.
  // WHICH accessible rooms a user shows, and in what order, is the separate view
  // preference (`hidden`/`order` below) - never this field.
  allowedRooms: string[];
  // View preference (per-user, non-security). These split the
  // VIEW (which accessible rooms a user shows, and in what order) out of
  // ACCESS (allowedRooms / owner rule). They never gate security; the
  // projection applies them ON TOP of the access set.
  //   - `hidden`: rooms the user has explicitly hidden from their own view.
  //     Effective shown = accessible \ hidden. An owner who hides a room
  //     still has ACCESS to it (a re-show consults only access, never this).
  //   - `order`: SPARSE explicit room order. Effective order = the rooms
  //     listed here (that are accessible+shown), in this order, then any
  //     remaining accessible+shown rooms in the office's room order. A
  //     brand-new or never-reordered user has `order: []` and falls back to
  //     the office order, so newly-created rooms append at the end for free.
  //   - `tucked`: shown rooms the user moved off the tab bar into its
  //     overflow chip. Unlike `hidden`, a tucked room stays in the projection,
  //     so its agents and presence still reach the user. A hidden room keeps
  //     its tucked flag; hidden wins at display.
  // All default to `[]` (backfilled on load for legacy records).
  hidden: string[];
  order: string[];
  tucked: string[];
  // Rooms whose turn ends also push to the member's devices
  // (server/web-push-delivery.ts). Independent of notifRooms, and held within
  // the shown rooms by the same clamp. Defaults to `[]`.
  pushRooms: string[];
  // Self-described member profile prompt. Auto-injected into the system
  // prompt of every agent owned by this user, so the agent has standing
  // context about who its owner is. Other agents can also look up this
  // field for any user via ~/.isomux/users.json when a different member
  // messages them. Optional; null/empty means no profile prompt.
  // Named "member" rather than "owner" because the field exists on every
  // user record regardless of role (member is the superset; UserRole
  // "owner" is the admin-privilege flag).
  memberPrompt: string | null;
  // Personal preferences, written through PATCH /api/me/preferences, never
  // through the selfOrOwner users.update route. The language is SELF-only;
  // the voice fields also have PATCH /api/users/:username/voice, which an
  // owner reaches for a member (task 7a3b4114). They ride the same private
  // channels as the rest of this record (self + admin), never the public
  // wire.
  //
  // `language`: one of shared/languages.ts SUPPORTED_LANGUAGES, or null when
  // the user has never picked one. Drives the reply-language clause in the
  // agent system prompt plus the voice input/output locale. null means "no
  // clause" - agents behave exactly as they did before the setting existed.
  language: SupportedLanguageCode | null;
  // `voiceInput`: what the composer mic uses (shared/voice.ts). Absent means
  // "browser", the default, so legacy records need no rewrite.
  voiceInput?: VoiceInput;
  // `voiceOutput`: what read aloud uses; absent means "browser".
  // `voiceName`: the OpenAI voice; absent means DEFAULT_VOICE_NAME.
  voiceOutput?: VoiceOutput;
  voiceName?: VoiceName;
  // `recordingWords`: the member's words and their stand-ins for recording
  // mode (shared/recording-redact.ts). Absent means never saved: the
  // default list (the office name) applies.
  recordingWords?: RecordingWord[];
  // The failed-agent Inbox items the member dismissed (task ddf02829), as
  // "<agentId>:<since>" keys (ui/inbox-agent-items.ts failureKey). Absent
  // reads as none. Written whole through prefs.update.
  inboxDismissed?: string[];
  // The ask ids and Inbox item keys the member's Asks tab showed, on any of
  // their devices (task 64d3950a), oldest first: the Inbox badge counts only
  // the open ones not in it. Only added to, through view.markInboxSeen, and
  // capped at INBOX_SEEN_MAX (the oldest go). Absent reads as none.
  inboxSeen?: string[];
  // The desktop sidebar's Pinned list (task 5dac6b9b), in the member's order,
  // written whole through view.setPinned: pinned agent ids and
  // member:<userId> keys (task b2889127, shared/sidebar-pins.ts). Absent
  // reads as none.
  pinnedAgents?: string[];
  // The agents the member last sent a message to from a signed-in session,
  // newest first (task 5dac6b9b): the sidebar's Recent list. The server
  // writes it on agents.sendMessage; absent reads as none.
  recentAgents?: string[];
  // The IANA time zone the member's browser last reported (task 2f7ee072):
  // their agents' TZ and the zone of the schedule times they set. Absent:
  // never reported.
  timeZone?: string;
  // Set when an owner creates the member (users.create); removed by the
  // member's first accepted sign-in link. Absent on every other record,
  // legacy ones included: absent means "has signed in".
  pendingSignIn?: true;
  // A member's permission pack (task 134b8f77): every identity of this member
  // (session, API tokens, agents, cron runs, apps) is capped to its areas.
  // Absent = a full member. Never on an owner.
  pack?: MemberPack;
  // The chat shows every tool call (task e7579473). Absent = the chat folds
  // the tool calls that are not office actions into one "N steps" line, the
  // default for every member, legacy records included. Written through
  // prefs.update, memberChat.update and users.create.
  showToolCalls?: true;
  // The chat shows every message between agents (task d5c0f33d). Absent =
  // the chat folds each run of them into one line, the default for every
  // member. Written through the same three routes as showToolCalls.
  showAgentMessages?: true;
}

// Office-wide user display metadata: the ONLY user shape allowed on an `all`
// event or the public roster. Excludes allowedRooms, memberPrompt, and
// view prefs by construction, so sensitive fields can never ride an `all`
// channel. Canonical home (next to UserRecord + the ServerMessage that
// references it); re-exported from contract-shapes.ts so the server
// route-table / event-registry import sites keep importing from one module.
export type UserPublicWire = Pick<
  UserRecord,
  "id" | "name" | "role" | "avatarColor" | "avatarVariant" | "createdAt"
>;

// Sent to the client over the WS at connect time so the UI knows whether to
// render owner-only surfaces (Access pane, "Sign out" reachability, etc.).
// Display name is derived from the user record at the moment of send, so a
// rename propagates to the wire on the next session_context emission.
export interface SessionContext {
  userId: string;
  username: string;
  role: UserRole;
  // 8-char display prefix of the current session. Lets the Access pane
  // identify "this is my row" without trusting the client to track it.
  // Used to hide the Revoke button on the user's own session row (the
  // server-side gate is the actual safety enforcement; this is UX only).
  currentSessionPrefix: string;
  // Per-WS-connection id (live-avatars feature). Multiple tabs of the
  // same user share `currentSessionPrefix` because the auth session is
  // cookie-scoped, but each tab gets its own connectionId so the per-
  // tab ghost identity stays distinct (per-session presence in the
  // design memo means per-tab, not per-cookie). Generated server-side
  // on WS open, sent down in session_context, and round-tripped in
  // every PresenceInfo so clients can filter their OWN connection's
  // ghost from the scene when in LogView.
  connectionId: string;
  // The Claude families that run an older model without effort and Auto in
  // this member's env (Bedrock or Vertex without a 5.x pin). The spawn and
  // edit dialogs pass it to the claudeFamilySupports* gates. Sent again when
  // office or personal variables are saved.
  limitedClaudeFamilies?: string[];
  // The models Claude families run in this member's env (ClaudeFamilyModels),
  // for the model labels in the spawn and cronjob dialogs.
  claudeFamilyModels?: ClaudeFamilyModels;
}

// Wire shape for an outstanding invite (owner UI). Raw token never crosses
// the wire - only the 8-char display prefix.
// What a sign-in link is for (task 3be8a01f). A member has at most one live
// link of each kind: a new link replaces only the older one of its kind.
// owner: made by an owner or the admin socket. self: New device. email: asked
// for on the sign-in wall. confirm: confirms a member's email address.
export type InviteKind = "owner" | "self" | "email" | "confirm";

// How a session was signed in (task 3be8a01f). Absent on sessions made
// before the field existed.
export type SessionSource = "invite" | "device" | "email" | "admin" | "claim";

export interface InviteWire {
  tokenPrefix: string;
  kind: InviteKind;
  username: string | null; // null when the invitee chooses their name (legacy)
  label?: string;
  role: UserRole;
  createdBy: string | null; // null for bootstrap (no owner existed yet)
  createdAt: number;
  expiresAt: number;
  bootstrap?: true; // present on bootstrap invites so the UI can label them
  // Owner list only (task 1492af52): the link has expired, and an owner can
  // still extend it.
  expired?: true;
  // An owner can give the link another 3 days (POST /api/invites/:prefix/extend).
  extendable?: true;
  // Legacy new-member invites only: room grants attached at mint time, which
  // seed the created record's allowedRooms on accept. Present only when
  // non-empty. Sign-in links for existing members never carry grants.
  allowedRooms?: string[];
}

// Wire shape for a single live-presence entry (live-avatars feature).
// One PresenceInfo per active WS connection whose ghost is renderable;
// off-scene sessions (viewMode "away" with no currentRoomId) are omitted
// from the broadcast entirely. Display fields (username, avatarColor,
// avatarVariant) are baked into the wire so clients don't need to join
// against the users map at render time - avoids races where a fresh
// presence_list arrives before users_list catches up.
export interface PresenceInfo {
  // Per-connection id matching SessionContext.connectionId on the
  // owning client. Stable for the lifetime of the WS; replaced on
  // reconnect. The React key + sort key for ghosts; clients identify
  // their OWN ghost by comparing this against
  // state.sessionContext.connectionId.
  connectionId: string;
  // Stable user id. The click-to-open-user-settings shortcut on a ghost
  // resolves to this id so the modal preopens the right user even if
  // their display name has just changed.
  userId: string;
  username: string;
  // Per-device label set in DeviceSettings (e.g. "Phone", "Laptop").
  // Surfaced on the name-tag chip so other members can tell which of
  // a user's devices the ghost belongs to. null when the device hasn't
  // picked a label - the chip falls back to just the username.
  device: string | null;
  avatarColor: string;
  avatarVariant: GhostVariant;
  // Global stable room id (matches RoomWire.id) where this session's ghost
  // appears - the SOLE presence room reference, ALWAYS a global id. Recipients
  // render the ghost only when it matches their OWN selected room id. null when
  // the session has not yet sent its first presence_update or is off-scene.
  currentRoomId: string | null;
  // Absent on older servers; null means waiting beside the lobby floor.
  lobbySpotId?: string | null;
  focusedAgentId: string | null;
  viewMode: "office" | "log" | "away";
  // Absent on older servers. The wall item the ghost stands beside.
  page?: PresencePage | null;
}

// Wire shape for an active session (owner UI).
export interface SessionWire {
  sessionPrefix: string; // 8-char display prefix; not the full token
  // Stable owning-user id (authoritative on the stored session). The Users
  // page groups sessions per user by this, so a rename or casing change can
  // never split one user's sessions across roster rows.
  userId: string;
  username: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  userAgent: string | null;
  // Last-known device label for this session - the same client-supplied label
  // (DeviceSettings localStorage) that presence name-tags show, e.g. "Phone".
  // Stamped server-side from the session's own presence_update stream; null
  // until the device names itself. Read-only exposure: there
  // is no API to set it directly.
  device: string | null;
  // How the session was signed in; absent on sessions older than the field.
  source?: SessionSource;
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

export type ProviderAccountProvider = "codex" | "claude";
export type ProviderAccountScope = "office" | "personal";
export type ProviderAccountStatus =
  "connected" | "not_connected" | "unavailable";
export type ProviderLoginStatus =
  "idle" | "waiting_external" | "succeeded" | "failed" | "interrupted";

// The holder's own sign-in while it holds the directory. Only on the
// wire of the member who started it: the link and the code are theirs.
export type ProviderLoginWire =
  | { phase: "starting" }
  | { phase: "waiting"; authUrl: string; userCode?: string }
  | { phase: "verifying" };

export interface ProviderLoginQueueWire {
  holderName: string;
  startedAt: number;
}

// Where a variable in an agent's env comes from: the server's own env (the
// agent host's base env), an office or member variable, or an office or
// member secret. The last one to define the name wins.
export type EnvVariableSource =
  | "server"
  | "office_variable"
  | "office_secret"
  | "member_variable"
  | "member_secret";

// A Claude engine env (env-loader.ts, opts.claude) can also get a name from
// the Claude API key set on the Model providers page (task 2abdc171): the
// member's own or the office's.
export type ClaudeEnvSource =
  EnvVariableSource | "member_provider_key" | "office_provider_key";

export interface ProviderAccountWire {
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  accountStatus: ProviderAccountStatus;
  loginStatus: ProviderLoginStatus;
  login?: ProviderLoginWire;
  accountLabel?: string;
  // The viewer's Claude agents sign in with a model key from here:
  // ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN when it reaches the CLI
  // (behind a base URL). Absent: no key, or a sign-in wins.
  apiKeySource?: EnvVariableSource;
  // The variable name of that key.
  apiKeyName?: string;
  // An API key is set on the Model providers page for this scope (tasks
  // 2abdc171, b34bf45c). Never the key itself.
  apiKey?: boolean;
  // Claude only (task e1aabe70): the cloud that owns this scope's route.
  // "entry": the scope's Bedrock or Vertex entry on the Model providers page.
  // "server": on the office wire only, the environment Isomux starts with
  // selects the cloud and no office entry exists. Never a credential, nor
  // which kind of credential.
  cloud?: ProviderCloudWire;
  // Claude only: the cloud switch (CLAUDE_CODE_USE_BEDROCK or
  // CLAUDE_CODE_USE_VERTEX) that this scope's variables or secrets still turn
  // on. It no longer selects a cloud; the card says so.
  cloudVariable?: string;
  shared?: boolean;
  // The one account per provider the viewer's agents use now
  // (ProviderAccountManager.effectiveTarget). Absent when it cannot be told.
  effective?: boolean;
  canBrowserLogin: boolean;
  externalCli?: boolean;
  explicitDirectory?: boolean;
  error?: string;
  loginQueue?: ProviderLoginQueueWire;
}

export interface ProviderAccountsWire {
  accounts: ProviderAccountWire[];
}

export interface ProviderLoginStartReq {
  method?: "browser" | "device";
  scope: ProviderAccountScope;
}

export interface ProviderLoginStartRes {
  account: ProviderAccountWire;
  authUrl?: string;
  userCode?: string;
}

export interface ProviderLoginCallbackReq {
  scope: ProviderAccountScope;
  code: string;
}

// The member routes of an owner (task f183fac3) act on the member's personal
// sign-in only: a scope, if sent, must be "personal".
export interface MemberProviderScopeReq {
  scope?: "personal";
}

export interface MemberProviderLoginStartReq extends MemberProviderScopeReq {
  method?: "browser" | "device";
}

export interface MemberProviderLoginCallbackReq extends MemberProviderScopeReq {
  code: string;
}

export interface ProviderLoginCancelReq {
  scope: ProviderAccountScope;
}

export interface ProviderDisconnectReq {
  scope: ProviderAccountScope;
}

// The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c).
export interface ProviderApiKeySetReq {
  scope: ProviderAccountScope;
  key: string;
}

export interface ProviderApiKeyRemoveReq {
  scope: ProviderAccountScope;
}

export interface MemberProviderApiKeySetReq extends MemberProviderScopeReq {
  key: string;
}

// A Claude cloud route of the Model providers page (task e1aabe70): Amazon
// Bedrock or Google Vertex AI, set per scope like the API key. "machine":
// no stored credential; the engine uses the credentials of the environment
// it starts in (an instance role, IRSA, ~/.aws, gcloud).
export type ClaudeCloudEntry =
  | {
      cloud: "bedrock";
      region: string;
      credential:
        | { kind: "bedrock_api_key"; apiKey: string }
        | { kind: "access_key"; accessKeyId: string; secretAccessKey: string }
        | { kind: "machine" };
    }
  | {
      cloud: "vertex";
      projectId: string;
      region: string;
      credential:
        { kind: "service_account"; json: string } | { kind: "machine" };
    };

export type ClaudeCloudName = ClaudeCloudEntry["cloud"];

// What the wire says of a cloud route: never the credential.
export interface ProviderCloudWire {
  name: ClaudeCloudName;
  region: string;
  projectId?: string;
  from: "entry" | "server";
}

export interface ProviderCloudSetReq {
  scope: ProviderAccountScope;
  entry: ClaudeCloudEntry;
}

export interface ProviderCloudRemoveReq {
  scope: ProviderAccountScope;
}

export interface MemberProviderCloudSetReq extends MemberProviderScopeReq {
  entry: ClaudeCloudEntry;
}

// Update-available status feeding the header banner (server/update-checker.ts).
// Mode is decided by the box shape: "commit" on source checkouts (what HEAD
// runs vs. the repo's latest release and the GitHub main tip - the notice
// gives full context across both dimensions so pulling is an informed choice),
// "release" on updater-managed boxes with an /etc/isomux/update.conf (running
// release vs. the repo's latest GitHub release - the banner means "a new
// release exists", applied via the owner-only update trigger), and on
// container images with no update.conf (applied with the platform's own
// deployment; see `apply`). See
// internal-docs/release-design.md. Commit-mode copy is composed from this
// shape in shared/update-notice.ts.
export type UpdateStatusWire =
  | {
      mode: "commit";
      // False = quiet: fully current, ahead of main (local-only commits), or
      // diverged. Ahead-of-main quiet is absolute, even with a newer release
      // out.
      updateAvailable: boolean;
      // A file the office process has mapped (a system library, Bun) was
      // replaced on disk: the office runs the old copy until it restarts
      // (server/restart-due.ts). Absent: false.
      restartDue?: boolean;
      // When the last completed release check ended, epoch ms. Absent: none
      // completed since the office started.
      checkedAt?: number;
      // This office runs no release checks (no GitHub repository to ask, or no
      // commit to compare).
      checksOff?: true;
      // What this box runs: the exact CalVer tag when HEAD is at one, else
      // null with the full HEAD sha as the display identity.
      current: { release: string | null; sha: string };
      // The repo's latest GitHub release; null when none exist yet.
      latest: { tag: string; url: string | null } | null;
      // This box vs. `latest`: "current" (on it), "behind" (latest is newer),
      // "ahead" (past it), "unknown" (no CalVer release reachable from HEAD).
      // Meaningless while `latest` is null.
      releaseStanding: "current" | "behind" | "ahead" | "unknown";
      // Commits the GitHub main tip has beyond this box's reference point:
      // the newest of {HEAD's tag, latest release} when HEAD is tagged, else
      // HEAD itself. 0 while quiet.
      mainAhead: number;
    }
  | {
      mode: "release";
      updateAvailable: boolean;
      // As in commit mode.
      restartDue?: boolean;
      checkedAt?: number;
      checksOff?: true;
      // What this box runs: the exact release tag when pinned to one, else
      // null with `version` (git describe) as the display fallback.
      current: { release: string | null; version: string | null };
      // The repo's latest release; null when none exist yet (pre-first-release
      // boxes stay quiet).
      latest: {
        tag: string;
        publishedAt: string | null;
        url: string | null;
      } | null;
      // Newest marked security release after the running tag. This remains set
      // when a later ordinary release is newest, because that release contains
      // the fix too. Null means the complete release scan found none.
      securityUpdate: {
        tag: string;
        publishedAt: string | null;
        url: string | null;
      } | null;
      // How the owner applies a release. "host": the installed host updater
      // (update.conf present; the pane offers Update now). "image": a container
      // with no host updater (Render, Kubernetes, other hosts); the owner
      // deploys the new release with the platform, and `guide` picks the
      // platform guide the pane links.
      apply: UpdateApply;
      // The running or last update on an updater-managed box, from the
      // updater's progress file (server/update-progress.ts). Absent or null:
      // no record. "requested": the launch was accepted and the updater has
      // not published its first phase yet.
      progress?: UpdateProgressWire | null;
      // What the installer reported about the update that brought this
      // version up (server/update-checker.ts readUpdateOutcome). Present only
      // with messages and only for the running release.
      outcome?: UpdateOutcomeWire;
    };

export interface UpdateOutcomeWire {
  target: string;
  // UTC timestamp the installer wrote.
  at: string;
  // English sentences from the installer, shown as written.
  messages: string[];
}

export interface UpdateProgressWire {
  attempt: string | null;
  // A phase name from scripts/update.sh; null while requested.
  phase: string | null;
  result: "requested" | "running" | "ok" | "failed";
  // When the updater started this attempt, epoch ms. Null or absent while
  // requested, and for a record from an older updater.
  started?: number | null;
  // The release tag the attempt goes to. Null or absent while requested and
  // for a record from an older updater.
  target?: string | null;
  // A failed attempt only: the updater's own message. Every session gets
  // this event, so the updater's sanitize and redaction is the boundary.
  message?: string | null;
}

export type UpdateApply =
  | { kind: "host" }
  | {
      kind: "image";
      guide: "kubernetes" | "render" | "container" | "homebrew";
    };

// Server → Browser messages
// OpenCode's supervisor and office proxy run only on Linux and macOS (see
// server/backends/opencode/runtime.ts).
export type UnavailableEngines = Partial<
  Record<AgentBackendType, "needs_linux">
>;

// Office features this host cannot run. Apps need systemd (server/app-hosting.ts).
// Why agents do not run in their own PID namespace (server/process-isolation.ts).
export type ProcessIsolationReason =
  "needs_linux" | "no_bwrap" | "denied" | "apparmor" | "turned_off";

export type UnavailableFeatures = Partial<Record<"apps", "needs_linux">>;

export type ServerMessage =
  | { type: "api_token_log_entry"; tokenId: string; entry: ApiTokenLogEntry }
  | {
      type: "full_state";
      agents: AgentInfo[];
      recentCwds: string[];
      office: OfficeWire;
      rooms: RoomWire[];
      // ACL-filtered list of currently-killed agents for the spawn menu's
      // revive chips. Sorted killedAt desc, capped server-side. Empty array
      // for sessions with no killed agents in visible rooms.
      killedAgents: KilledAgentSummary[];
      interactions?: AgentChoiceInteraction[];
      // Engines this office's host cannot run, with the reason. Absent on
      // older servers, where every engine is available.
      unavailableEngines?: UnavailableEngines;
      unavailableFeatures?: UnavailableFeatures;
      // Each room chat the caller reaches (the lobby and every open room
      // they can access), by room id. Absent on older servers and for a
      // member pack without the membersChat area.
      roomChats?: Record<string, MembersChatSummary>;
      // The caller's 1:1 chats with other members. Absent on older servers
      // and for a member pack without the directMessages area.
      memberDms?: MemberDmSummary[];
      // The lobby elevator's floors, in the order they were added. Absent on
      // older servers.
      floors?: Floor[];
      // The UI build the server serves now (server/ui-build.ts). Absent when
      // unknown and on older servers.
      uiBuild?: string;
      // The socket loads chats when they open (task 9ebe887d): the server
      // honored LOGS_ON_OPEN_WS_PARAM. Absent: the connect replay follows.
      logsOnOpen?: true;
    }
  | { type: "agent_added"; agent: AgentInfo }
  // Carries the agent's pre-removal roomId; delivery is scoped to sessions
  // that can see that room (same posture as the killed_agent_* pair below),
  // so a session outside the room never learns the id existed.
  | { type: "agent_removed"; agentId: string; roomId: string }
  | { type: "agent_updated"; agentId: string; changes: Partial<AgentInfo> }
  | { type: "interaction_added"; interaction: AgentChoiceInteraction }
  | { type: "interaction_removed"; interactionId: string; agentId: string }
  // Killed-agent chip lifecycle. ACL-filtered server-side: both variants
  // are delivered only to sessions whose visible rooms include the
  // agent's `lastRoomId` (the room it was killed in, captured in the
  // history snapshot). Carrying `lastRoomId` on the removed variant
  // closes a tiny information-leak: an unfiltered removed-event would
  // tell a session a hidden killed-agent id became alive again, even
  // though that session never saw the corresponding added event.
  | { type: "killed_agent_added"; agent: KilledAgentSummary }
  | { type: "killed_agent_removed"; agentId: string; lastRoomId: string }
  // `open` is on a live frame only, never on a replayed one (AgentEvent log_entry).
  // requestId: a frame of the open_log replay with that id (task 9ebe887d);
  // absent on live frames and on the connect replay.
  | { type: "log_entry"; entry: LogEntry; open?: true; requestId?: string }
  // One agent sent a message to another agent in the same room: the office
  // view flies an envelope between their desks. Live only, never replayed.
  | { type: "agent_message_flight"; fromAgentId: string; toAgentId: string }
  // End of one open_log replay (task 9ebe887d): the agent's replayed entries
  // are all sent. tail echoes the request's; refused: the socket may not read
  // this agent's log, and nothing was replayed.
  | {
      type: "log_open_done";
      agentId: string;
      requestId: string;
      tail?: number;
      // A load with a tail whose replay started at the first entry: it
      // holds the whole log (task 9ebe887d slice 3).
      whole?: true;
      refused?: true;
      // The end of a read of this past session (open_log with sessionId).
      sessionId?: string;
    }
  // End of the transcript replay that follows full_state on every (re)connect.
  // Without it the replay is an unterminated burst of log_entry frames, and a
  // client that wants to swap the whole transcript in at once has to guess when
  // the burst ended - a guess that shows either a blank conversation or a stale
  // one. Sent per socket, right after the last replayed frame, by both replay
  // sites (the WS open handler and the mid-session projected refresh). Carries
  // no payload: the frames themselves are the content, this is only the fence
  // at the end. A client that never receives it (old server, dropped frame)
  // must still converge on its own.
  | { type: "log_replay_complete" }
  // The member reordered their rooms and the visible set did not change: the
  // socket's projected room list in the new order, to that member's sockets
  // only. A full_state would replay every visible transcript for a move.
  | { type: "room_order_updated"; rooms: RoomWire[] }
  | {
      type: "slash_commands";
      agentId: string;
      // A frame of the open_log replay with that id (task 9ebe887d).
      requestId?: string;
      commands: {
        name: string;
        description?: string;
        aliasFor?: string;
        // No-arg commands EXECUTE on click in the "Skill" popover instead of
        // copying `/name ` into the composer (see SkillsPopover).
        autoRun?: boolean;
      }[];
      skills: SkillInfo[];
    }
  // rollback: this clear restores a prior timeline (failed edit-fork rollback),
  // not a conversation boundary - clients keep the unread dot.
  | { type: "clear_logs"; agentId: string; rollback?: boolean }
  // replay: the scrollback the terminal_open handler seeds a newly opened
  // panel with, not live output. The client parses a replayed chunk with the
  // terminal's query answers suppressed, because an answer to a query some
  // program asked minutes ago reaches the PTY as if it had been typed (see
  // ui/log-view/terminal-replay-guard.ts).
  | { type: "terminal_output"; agentId: string; data: string; replay?: true }
  | {
      type: "terminal_status";
      agentId: string;
      process: string;
      shell: boolean;
      // The secrets in the agent's scope changed after this terminal started:
      // it keeps its old environment until it restarts.
      envStale?: true;
      // The office records this terminal session; the panel shows the notice.
      recorded?: true;
    }
  | { type: "terminal_exit"; agentId: string; exitCode: number }
  | {
      type: "editor_external_change";
      agentId: string;
      path: string;
      mtime: number;
      rev: number;
    }
  // The watched file was confirmed deleted on disk (distinct from a content
  // change: there is nothing to reload). Same recipient scoping as
  // editor_external_change.
  | { type: "editor_file_deleted"; agentId: string; path: string }
  | {
      type: "office_settings_updated";
      prompt: string | null;
      name: string | null;
    }
  // Whole-board hydration: sent on connect and when a recipient's room ACCESS
  // changes (both re-project from scratch). A single task mutation does NOT ride
  // this - it arrives as one of the two deltas below, which is ~1KB instead of
  // the whole board.
  // A room chat (task 5b055cf3). A message event carries a post or an
  // in-place update. updateOnly replaces held messages without appending an
  // unloaded message or raising unread.
  | {
      type: "room_chat_message";
      roomId: string;
      message: MembersChatMessage;
      updateOnly?: boolean;
    }
  | { type: "room_chat_deleted"; roomId: string; id: string }
  // The lobby elevator's floors after an add or a remove.
  | { type: "floors_updated"; floors: Floor[] }
  // The recipient's own read pointer moved (from any of their devices).
  | {
      type: "room_chat_read";
      roomId: string;
      readPointer: string | null;
      unread: number;
    }
  // 1:1 chats between two members. Each member gets their own copy, with
  // peerId naming the other member; dm_read reaches only the reader.
  | {
      type: "dm_message";
      peerId: string;
      message: MembersChatMessage;
      updateOnly?: boolean;
    }
  | { type: "dm_deleted"; peerId: string; id: string }
  | {
      type: "dm_read";
      peerId: string;
      readPointer: string | null;
      unread: number;
    }
  // summary: open and in-progress tasks only, each without its description
  // (a socket that asked with TASKS_SUMMARY_WS_PARAM). Absent: the whole board.
  | { type: "tasks"; tasks: TaskItem[]; summary?: true }
  // One task was created or changed, and the recipient can see it. Upsert, not
  // separate created/updated: per recipient an update can be the FIRST time the
  // task is visible (they just gained access to its room), so the client
  // replaces-or-appends by id.
  | { type: "task_upserted"; task: TaskItem }
  // Drop this task from the board. Either it was deleted, or it was re-filed
  // into a room this recipient cannot access - from their seat both are "gone".
  | { type: "task_deleted"; taskId: string }
  // Apps, per-recipient projected for the same reason task deltas are: owners
  // receive management rows and creator-room viewers receive launch-only rows.
  // A dependency change can add or remove a row without changing the app. No
  // whole-list event to match `tasks` - the Apps tab fetches GET /api/apps when
  // it opens, because reading app state costs a systemd call and almost nobody
  // opens the tab.
  | { type: "app_upserted"; app: AppListWire }
  // The app is gone from this recipient's list. Only its name travels: an app
  // this recipient could not see never produced a frame in the first place.
  | { type: "app_deleted"; name: string }
  // One page was raised, re-raised, acked or resolved, and the recipient can
  // see it (its room; for an app page also the app owner and office owners).
  // There is no whole-list event: a pager view reads GET /api/pager when it
  // opens and after a reconnect.
  // An ask addressed to the recipient was created or edited. Only the
  // target member receives it; the UI reads GET /api/asks after each
  // reconnect.
  | { type: "ask_upserted"; entry: AskMemberWire }
  // An ask addressed to the recipient closed (reply, dismiss, delete); `by`
  // is who answered, for a member who reaches the room.
  | { type: "ask_removed"; id: string; by?: string }
  // Another member's open ask, for an office owner only
  // (askShownToOwnerAsOther); the UI reads GET /api/asks/others after each
  // reconnect.
  | { type: "others_ask_upserted"; entry: AskAgentWire }
  | { type: "others_ask_removed"; id: string }
  // Webhooks: only the hook owner and office owners receive these.
  | { type: "webhook_upserted"; webhook: WebhookWire }
  | { type: "webhook_deleted"; id: string }
  | { type: "room_created"; room: RoomWire }
  | { type: "room_closed"; roomId: string }
  | { type: "room_renamed"; roomId: string; name: string }
  | { type: "room_settings_updated"; roomId: string; prompt: string | null }
  | { type: "room_pet_updated"; roomId: string; pet: RoomPet | null }
  | { type: "room_skin_updated"; roomId: string; skin: RoomSkin | null }
  | { type: "room_decor_updated"; roomId: string; decor: RoomDecor | null }
  | { type: "room_cwd_updated"; roomId: string; cwd: string | null }
  | { type: "users_list"; users: UserPublicWire[] }
  | { type: "user_updated"; user: UserPublicWire; prevName?: string }
  // Owners-audience FULL records (UserAdminWire === UserRecord). SEPARATE event
  // ids so the all-audience users_list/user_updated above stay public-only - no
  // recipient-dependent payload behind one id.
  | { type: "users_admin_list"; users: UserRecord[] }
  | { type: "user_admin_updated"; user: UserRecord; prevName?: string }
  // Recipient-scoped to the subject: their OWN full record (UserSelfWire ===
  // UserRecord), incl. at connect hydration since users_list is now public-only.
  | { type: "user_self_updated"; user: UserRecord; prevName?: string }
  | { type: "provider_accounts_updated"; accounts: ProviderAccountWire[] }
  | { type: "whatsapp_status"; status: WhatsAppStatus }
  | { type: "discord_status"; bots: DiscordBot[] }
  | { type: "telegram_status"; bot: TelegramBot | null }
  | { type: "session_context"; context: SessionContext }
  // totalOnlineUsers counts distinct userIds across ALL live presence
  // entries (including off-scene viewMode="away" sessions whose
  // entries are otherwise filtered from `entries` for the in-scene
  // ghost wire). Same value for every recipient - it answers "who is
  // online anywhere in the office", not "who is in rooms I can see".
  // onlineUserIds is the id set behind that count (same all-audience
  // aggregate, same cadence); the Users page reads it for the per-user
  // online dot, which `entries` can't answer (room-filtered, off-scene
  // sessions omitted).
  | {
      type: "presence_list";
      entries: PresenceInfo[];
      totalOnlineUsers: number;
      onlineUserIds: string[];
    }
  // Owner-only: unfiltered global rooms list. Owners with an explicit
  // allowedRooms list still see only their subset in the main UI, but
  // need every room here to manage other users' room access. Members
  // never receive this message.
  | { type: "all_rooms_list"; rooms: RoomWire[] }
  | { type: "invites_list"; invites: InviteWire[] }
  | { type: "removed_members"; members: RemovedMemberWire[] }
  | { type: "sessions_active_list"; sessions: SessionWire[] }
  | { type: "session_revoked"; sessionPrefix: string }
  | { type: "invite_revoked"; tokenPrefix: string }
  | { type: "session_expired" }
  | ({ type: "update_status" } & UpdateStatusWire)
  // The served UI build changed (a build:ui with no restart). null: unknown.
  | { type: "ui_build"; uiBuild: string | null }
  | {
      type: "cronjobs_state";
      cronjobs: CronjobListWire[];
      cronjobsPrompt: string | null;
    }
  | { type: "cronjob_added"; cronjob: CronjobListWire }
  | { type: "cronjob_updated"; cronjob: CronjobListWire }
  | { type: "cronjob_deleted"; id: string }
  | { type: "cronjobs_prompt_updated"; value: string | null }
  | { type: "cronjob_run_updated"; run: CronjobRun }
  | { type: "pong" };

// Browser → Server commands
export type ClientCommand =
  // Load one chat (task 9ebe887d): subscribe this socket to the agent's live
  // entries and replay its log (the last `tail` entries, or all), then
  // log_open_done. A new open_log for the agent replaces a pending replay.
  // prefetch: a background prefetch, behind every other load in the lane
  // (task 9ebe887d slice 3); any other open goes to the lane's front.
  // sessionId: a read of that past session of the agent instead (task
  // cf2a3311): its timeline as a resume would show it, then log_open_done
  // with the sessionId. It subscribes to nothing, ignores tail, and leaves
  // the agent's own open_log alone; a second read of the agent replaces it.
  | {
      type: "open_log";
      agentId: string;
      requestId: string;
      tail?: number;
      prefetch?: true;
      sessionId?: string;
    }
  // Cancel a pending open_log replay and drop the subscription. sessionId:
  // cancel that session read only.
  | {
      type: "close_log";
      agentId: string;
      requestId: string;
      sessionId?: string;
    }
  // Flow control of the open_log replays: the length of the replay frames
  // this socket received since its last log_ack (every frame with a
  // requestId, and each log_open_done that is not a refusal).
  | { type: "log_ack"; bytes: number }
  | { type: "terminal_open"; agentId: string }
  | { type: "terminal_status_request"; agentId: string }
  | { type: "terminal_input"; agentId: string; data: string }
  | { type: "terminal_resize"; agentId: string; cols: number; rows: number }
  | { type: "terminal_close"; agentId: string }
  | { type: "terminal_restart"; agentId: string }
  | {
      // Live-avatars feature: client tells the server where its ghost
      // should appear. Sent on initial WS open (after session_context
      // arrives), on focus change, on room change, and on view-mode
      // transitions (TaskView/Cronjobs/Settings open or close).
      // The server sanitizes currentRoomId against the sender's room access -
      // a stale or inaccessible id (e.g. from a race with an access revoke) is
      // clamped to null rather than rejected.
      type: "presence_update";
      // Global room id for the sender's ghost, or null when off-scene.
      currentRoomId: string | null;
      focusedAgentId: string | null;
      viewMode: "office" | "log" | "away";
      // The open page's wall item; the server keeps it only with "away".
      page?: PresencePage | null;
      // Client-supplied device label (localStorage isomux-device). A tab that
      // has not named its device sends none, and the server stores null.
      device?: string | null;
      // The browser's IANA time zone (task 2f7ee072). The server keeps the
      // last valid one on the user record.
      timeZone?: string;
      // This tab's id (ui/presence-tab.ts). A new connection with the id of
      // an older one of the same member replaces that one's ghost at once.
      tab?: string;
    }
  | { type: "lobby_move"; spotId: string }
  | { type: "ping" };

// Generate a stable 8-char hex room ID (used at room creation and during migration)
export function generateRoomId(existing?: string[]): string {
  return generateHexId(existing);
}
