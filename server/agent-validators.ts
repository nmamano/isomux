// Server-side validation for backend-specific spawn/edit options.
//
// The wire types are permissive (e.g. AgentInfo.permissionMode unions both
// backends' enums), so we narrow per agentType here. UI shouldn't send
// mismatched values, but a stale tab or hand-crafted client could.
//
// Used by both agent-manager.ts (agent spawn/edit) and the cronjob HTTP
// handlers (cron add/update). Cron-specific narrowing lives in
// validateCronjobPermissionMode below - its allowlist is a subset of the
// agent allowlist because cron runs unattended.

import {
  CODEX_DEFAULT_SANDBOX,
  CODEX_MODELS,
  DEFAULT_EFFORT,
  EFFORT_LEVELS,
  FAMILY_TO_MODEL,
  MODEL_FAMILIES,
  NEW_AGENT_PERMISSION_MODE,
  OPENCODE_TRACER_MODEL,
  claudeFamilySupportsMaxEffort,
  effortLevelsFor,
  isClaudeFamily,
  type AgentBackendType,
  type AgentInfo,
  type AgentPermissionMode,
  type CodexSandboxMode,
  type CronjobPermissionMode,
  type EffortLevel,
} from "../shared/types.ts";

// A Claude family limited in the agent's environment (limitedClaudeFamilies)
// has no Auto: auto becomes default, the stricter mode. A missing or unknown
// mode becomes the new-agent mode.
export function validatePermissionMode(
  agentType: AgentBackendType,
  raw: AgentPermissionMode | undefined,
  modelFamily = "",
  limited: readonly string[] = [],
): AgentPermissionMode {
  if (agentType === "codex") {
    // "on-failure" is deprecated in codex 0.130 (warns on use); migrate
    // to "on-request" at the boundary so we never persist the legacy value.
    if (raw === "on-failure") return "on-request";
    if (raw === "untrusted" || raw === "on-request" || raw === "never")
      return raw;
    return NEW_AGENT_PERMISSION_MODE.codex;
  }
  if (agentType === "opencode") {
    if (raw === "default" || raw === "bypassPermissions") return raw;
    return NEW_AGENT_PERMISSION_MODE.opencode;
  }
  if (raw === "auto") return limited.includes(modelFamily) ? "default" : "auto";
  if (raw === "default" || raw === "acceptEdits" || raw === "bypassPermissions")
    return raw;
  return NEW_AGENT_PERMISSION_MODE.claude;
}

export function validateModelFamily(
  agentType: AgentBackendType,
  raw: string | undefined,
): string {
  if (agentType === "codex") {
    // Pass-through: the picker is fed by Codex's model/list RPC which
    // returns auth-appropriate slugs that aren't necessarily in our
    // hardcoded CODEX_MODELS. We can't statically know the valid set, so
    // trust any non-empty string and let codex itself reject at thread/
    // start with a "model not supported" turn error (whose system_text
    // hint already points the user back at settings).
    if (raw && typeof raw === "string" && raw.length > 0) return raw;
    // Static fallback. Interactive spawns and engine switches with no model
    // resolve the login's default first (resolveCodexDefaultModel in
    // office-onboarding.ts), so this serves restore and failed discovery.
    return CODEX_MODELS[0].value;
  }
  if (agentType === "opencode") {
    return raw ?? "";
  }
  if (raw && isClaudeFamily(raw)) return raw;
  return MODEL_FAMILIES[0].family;
}

// Strict counterpart to validateModelFamily for INTERACTIVE spawn/edit input
// (the REST dep closures in isomux-office.ts). validateModelFamily preserves or
// fills persisted state without rejecting the whole boot restore. This boundary
// returns a human-readable error for live input that cannot belong to the
// selected backend.
//
// Rules:
// - absent/empty raw -> backend-specific: OpenCode rejects it because discovery
//   has no production fallback; the other backends use their defaults
// - claude: anything outside the static Claude family set is an error (e.g. a
//   Codex slug sent without agentType:"codex")
// - codex: reject only values that are recognizably Claude-shaped; the live
//   auth-dependent Codex list is not available at this synchronous boundary
// - opencode: validate only the provider/model shape because its connected list
//   is runtime-only and might not be loaded at request time
export function modelFamilyMismatchError(
  agentType: AgentBackendType,
  raw: string | undefined,
): string | null {
  // Absent means EXACTLY undefined or "" - no trimming, matching
  // validateModelFamily's codex canonicalizer (any length>0 string is a
  // provided value). A whitespace-only string is therefore a PROVIDED value
  // and fails the family checks below rather than sliding to the default.
  if (agentType === "opencode") {
    if (raw === undefined || raw === "") {
      return "OpenCode requires a connected provider/model selection.";
    }
    if (raw === OPENCODE_TRACER_MODEL) {
      return "The OpenCode tracer model is not available for production agents. Select a connected model.";
    }
    if (!raw.includes("/")) {
      return withEngineHint(
        `"${raw}" is not an OpenCode provider/model ID (expected provider/model).`,
        raw,
      );
    }
    return null;
  }
  if (raw === undefined || raw === "") return null;
  if (agentType === "codex") {
    // Reject only Claude-shaped values; accept every other non-empty value
    // because the Codex model/list is auth-dependent.
    return isClaudeShaped(raw)
      ? withEngineHint(`"${raw}" is not a Codex model.`, raw)
      : null;
  }
  if (isClaudeFamily(raw)) return null;
  const families = MODEL_FAMILIES.map((m) => m.family).join(", ");
  const message = `"${raw}" is not a Claude model family (valid: ${families}).`;
  return isClaudeShaped(raw) ? message : withEngineHint(message, raw);
}

// Case-insensitive so obvious foreign values such as "Opus-4" cannot evade the
// Codex check: claude-* and <Claude family>-*.
function isClaudeShaped(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.startsWith("claude-") ||
    MODEL_FAMILIES.some(
      ({ family }) => lower === family || lower.startsWith(`${family}-`),
    )
  );
}

// A model of another engine names the engine switch, so the error leads the
// caller to it: PATCH, spawn and cron all take agentType with the model.
function withEngineHint(message: string, raw: string): string {
  const [label, engine] = isClaudeShaped(raw)
    ? ["a Claude", "claude"]
    : raw.includes("/")
      ? ["an OpenCode", "opencode"]
      : ["a Codex", "codex"];
  return `${message} For ${label} model, set agentType to "${engine}".`;
}

// Interactive spawn/edit validation for the stored family plus the optional
// concrete model assertion accepted by the agent API. The backend consumes the
// family: Claude resolves it through FAMILY_TO_MODEL, while Codex and OpenCode
// use the stored ID directly.
export function resolveInteractiveModelSelection(
  agentType: AgentBackendType,
  modelFamily: string | undefined,
  model: string | undefined,
): { modelFamily: string | undefined; error: string | null } {
  let resolvedFamily = modelFamily;
  if (resolvedFamily === undefined && model !== undefined) {
    if (agentType === "claude") {
      resolvedFamily = MODEL_FAMILIES.find(
        ({ family }) => FAMILY_TO_MODEL[family] === model,
      )?.family;
      if (resolvedFamily === undefined) {
        return {
          modelFamily: undefined,
          error: isClaudeShaped(model)
            ? `"${model}" is not a mapped Claude model. Pass modelFamily instead (valid: ${MODEL_FAMILIES.map(({ family }) => family).join(", ")}).`
            : withEngineHint(`"${model}" is not a Claude model.`, model),
        };
      }
    } else {
      // Codex and OpenCode store the concrete model ID in modelFamily.
      resolvedFamily = model;
    }
  }
  const familyError = modelFamilyMismatchError(agentType, resolvedFamily);
  if (familyError) return { modelFamily: resolvedFamily, error: familyError };
  if (
    model === undefined ||
    resolvedFamily === undefined ||
    resolvedFamily === ""
  )
    return { modelFamily: resolvedFamily, error: null };
  const expected =
    agentType === "claude" && isClaudeFamily(resolvedFamily)
      ? FAMILY_TO_MODEL[resolvedFamily]
      : resolvedFamily;
  return {
    modelFamily: resolvedFamily,
    error:
      model === expected
        ? null
        : `modelFamily "${resolvedFamily}" resolves to model "${expected}", not "${model}".`,
  };
}

export function validateCodexSandbox(
  raw: CodexSandboxMode | undefined,
): CodexSandboxMode | undefined {
  if (
    raw === "read-only" ||
    raw === "workspace-write" ||
    raw === "danger-full-access"
  )
    return raw;
  // Cron relies on undefined to retain the adapter's workspace-write fallback;
  // agent defaults belong in resolveAgentEngineSettings below.
  return undefined;
}

// Mode of an agent spawned by an agent whose request names no permissionMode
// (task a7bdd069; Nil 2026-10-05, mapping by Isomux PM). The child never
// starts in a prompting mode: it gets its engine's new-agent mode. A Codex
// child of a Codex spawner in never keeps the spawner's sandbox; any other
// Codex child gets danger-full-access.
export function spawnedAgentMode(
  spawner: Pick<AgentInfo, "agentType" | "permissionMode" | "codexSandbox">,
  childType: AgentBackendType,
): { permissionMode: AgentPermissionMode; codexSandbox?: CodexSandboxMode } {
  const permissionMode = NEW_AGENT_PERMISSION_MODE[childType];
  if (childType !== "codex") return { permissionMode };
  const keepsSandbox =
    spawner.agentType === "codex" && spawner.permissionMode === "never";
  return {
    permissionMode,
    codexSandbox:
      (keepsSandbox && spawner.codexSandbox) || "danger-full-access",
  };
}

export function resolveAgentEngineSettings(
  agentType: AgentBackendType,
  raw: {
    modelFamily?: string;
    effort?: EffortLevel | null;
    permissionMode?: AgentPermissionMode;
    codexSandbox?: CodexSandboxMode;
  },
  limited: readonly string[] = [],
) {
  const modelFamily = validateModelFamily(agentType, raw.modelFamily);
  return {
    modelFamily,
    effort: validateEffort(agentType, modelFamily, raw.effort, limited),
    permissionMode: validatePermissionMode(
      agentType,
      raw.permissionMode,
      modelFamily,
      limited,
    ),
    codexSandbox:
      agentType === "codex"
        ? (validateCodexSandbox(raw.codexSandbox) ?? CODEX_DEFAULT_SANDBOX)
        : undefined,
  };
}

export function validateEffort(
  agentType: AgentBackendType,
  modelFamily: string,
  raw: EffortLevel | null | undefined,
  limited: readonly string[] = [],
): EffortLevel {
  if (agentType === "codex") {
    // Pass-through for Codex: the per-model supportedReasoningEfforts from
    // model/list is the real allow-list, and it can include values outside
    // our static EFFORT_LEVELS (e.g. "none"). Trust any non-empty string
    // and let codex reject at thread/start.
    if (raw && typeof raw === "string" && raw.length > 0) return raw;
    return DEFAULT_EFFORT;
  }
  if (!raw || !EFFORT_LEVELS.some((e) => e.level === raw))
    return DEFAULT_EFFORT;
  if (agentType === "opencode") return raw;
  // Claude family-level rules: "minimal" and "ultra" are unavailable; "max"
  // only where claudeFamilySupportsMaxEffort allows it. A family without
  // effort support (claudeFamilySupportsEffort) offers no levels, but it keeps
  // a stored value under the same rules: boot restore runs this validator, and
  // the CLI ignores effort on such a family, so rewriting it would change
  // nothing but the record.
  if (raw === "minimal" || raw === "ultra") return DEFAULT_EFFORT;
  if (raw === "max" && !claudeFamilySupportsMaxEffort(modelFamily, limited))
    return DEFAULT_EFFORT;
  return raw;
}

// Write-time check for an explicitly requested (model, effort) pair.
// validateEffort above stays the lenient normaliser for stored values (boot
// restore, a model-only edit): an old pair must load, not fail the office. A
// request is different - the caller can still choose - so the API refuses a
// pair the model does not offer rather than storing one that cannot run.
//
// `supported` is the model's effort list from the same backend listing the
// picker is drawn from; null means it could not be read, and the runtime's
// own normalisation stands. Claude's levels are static, so its callers pass
// null and the family rules above answer.
export function effortPairRefusal(
  agentType: AgentBackendType,
  modelFamily: string,
  effort: string,
  supported: readonly string[] | null,
  limited: readonly string[] = [],
): string | null {
  if (supported !== null) {
    if (supported.includes(effort)) return null;
    return supported.length > 0
      ? `"${effort}" is not an effort "${modelFamily}" offers (supported: ${supported.join(", ")}).`
      : `"${effort}" is not an effort "${modelFamily}" offers (it offers none).`;
  }
  if (agentType !== "claude") return null;
  const levels = effortLevelsFor("claude", modelFamily, limited).map(
    ({ level }) => level,
  );
  if (levels.includes(effort as EffortLevel)) return null;
  return levels.length > 0
    ? `"${effort}" is not an effort "${modelFamily}" supports (supported: ${levels.join(", ")}).`
    : `"${effort}" is not an effort "${modelFamily}" supports (it supports none).`;
}

// Cron-specific permission narrowing. The full agent permission set includes
// modes that block on human approval (Claude "default"/"acceptEdits"/"auto",
// Codex "untrusted"/"on-request"); those would hang forever in an unattended
// run because cron has no /resolve responder. Falls back to the safest
// per-backend default that runs without prompts.
//
// Claude "auto" is explicitly excluded - ClaudeSession always installs
// canUseTool, and cron's normalized consumer can't resolve approval_request
// events. A stale client sending `auto` is migrated to `bypassPermissions`.
export function validateCronjobPermissionMode(
  agentType: AgentBackendType,
  raw: string | undefined,
): CronjobPermissionMode {
  if (agentType === "codex") return "never";
  // OpenCode already reached this value through the non-Codex fall-through.
  // Keep the unattended standing-rule choice explicit so a later Claude
  // default change cannot silently move OpenCode back to Ask mode.
  if (agentType === "opencode") return "bypassPermissions";
  // Claude: only "bypassPermissions" is unattended-safe with the Backend
  // abstraction. Migrate legacy "auto" up to "bypassPermissions".
  if (raw === "bypassPermissions") return "bypassPermissions";
  return "bypassPermissions";
}
