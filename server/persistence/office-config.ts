// office-config.json and the office prompt.
import { join } from "path";
import { readFileSync, existsSync } from "fs";
import type { OfficeSettings } from "../../shared/types.ts";
import { voiceChoiceOf, type VoiceChoice } from "../../shared/voice.ts";
import { normalizePublicOrigin } from "../../shared/public-origin.ts";
import { TRUSTED_PROXY_VALUES, type TrustedProxy } from "../proxy-trust.ts";
import {
  DEFAULT_MEMBER_SHARE,
  validMemberShare,
} from "../../shared/member-usage-share.ts";
import { atomicWriteFileSync, ISOMUX_DIR } from "./base.ts";

const OFFICE_PROMPT_FILE = join(ISOMUX_DIR, "office-prompt.md");
const OFFICE_CONFIG_FILE = join(ISOMUX_DIR, "office-config.json");

// Office-level settings stored in office-config.json. envFile remains only as a
// boot-migration marker for old installs.
// On first load, if the legacy office-prompt.md exists and no config file does,
// fold the .md content into the JSON and leave the .md in place as a one-time backup.
//
// The same file also carries deployment-level keys not edited via the UI
// (currently `publicOrigin` - see docs/security-audit.md section 4.2). Those keys
// are NOT part of OfficeSettings; `loadOfficeConfig`/`saveOfficeConfig`
// only surface prompt + envFile + name + experimental settings to the
// UI-mutated office state. Save uses
// a read-modify-write so sibling keys outside OfficeSettings survive UI
// saves.
export function loadOfficeConfig(): OfficeSettings {
  try {
    if (existsSync(OFFICE_CONFIG_FILE)) {
      const parsed = JSON.parse(
        readFileSync(OFFICE_CONFIG_FILE, "utf-8"),
      ) as Partial<OfficeSettings>;
      return {
        prompt:
          typeof parsed.prompt === "string" && parsed.prompt
            ? parsed.prompt
            : null,
        envFile:
          typeof parsed.envFile === "string" && parsed.envFile
            ? parsed.envFile
            : null,
        name:
          typeof parsed.name === "string" && parsed.name.trim()
            ? parsed.name.trim()
            : null,
      };
    }
  } catch (err) {
    console.error("Failed to load office config:", err);
  }
  // Migration: fold legacy office-prompt.md into the config on first load.
  let legacyPrompt: string | null = null;
  try {
    if (existsSync(OFFICE_PROMPT_FILE)) {
      const raw = readFileSync(OFFICE_PROMPT_FILE, "utf-8");
      if (raw.trim()) legacyPrompt = raw;
    }
  } catch {}
  const config: OfficeSettings = {
    prompt: legacyPrompt,
    envFile: null,
    name: null,
  };
  // Only persist if the legacy prompt actually had content - otherwise a fresh
  // install touches a new file for no reason, and the next save/set will write
  // it anyway once there's real data.
  if (legacyPrompt) {
    try {
      atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(config, null, 2));
    } catch (err) {
      console.error("Failed to write initial office config:", err);
    }
  }
  return config;
}

export function saveOfficeConfig(config: OfficeSettings) {
  try {
    const merged: Record<string, unknown> = {
      ...readOfficeConfigRaw(),
      prompt: config.prompt,
      envFile: config.envFile,
      name: config.name,
    };
    // Retired panel preferences must not return on a later load.
    delete merged.experimental;
    atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(merged, null, 2));
  } catch (err) {
    console.error("Failed to save office config:", err);
  }
}

// The member usage cap switch and member share (server/member-usage-cap.ts).
// Kept in office-config.json beside OfficeSettings; an absent switch reads as
// off, an absent or invalid share as the default.
export function loadMemberUsageCap(): boolean {
  return readOfficeConfigRaw().memberUsageCap === true;
}

export function saveMemberUsageCap(enabled: boolean): void {
  saveOfficeConfigField("memberUsageCap", enabled);
}

// The office's voice default (server/office-voice.ts), beside the settings in
// office-config.json. An absent or unknown value reads as no default.
export function loadOfficeVoice(): VoiceChoice {
  const { voice } = readOfficeConfigRaw();
  return typeof voice === "object" && voice !== null
    ? voiceChoiceOf(voice)
    : {};
}

export function saveOfficeVoice(voice: VoiceChoice): void {
  saveOfficeConfigField("voice", voice);
}

// The fallback to the office sign-in (server/provider-fallback.ts), beside
// the settings in office-config.json. An absent switch reads as off.
export function loadProviderFallback(): boolean {
  return readOfficeConfigRaw().providerFallback === true;
}

export function saveProviderFallback(enabled: boolean): void {
  saveOfficeConfigField("providerFallback", enabled);
}

// The "Record terminals" switch (server/terminal-recorder.ts), beside the
// settings in office-config.json. An absent switch reads as off.
export function loadRecordTerminals(): boolean {
  return readOfficeConfigRaw().recordTerminals === true;
}

export function saveRecordTerminals(enabled: boolean): void {
  saveOfficeConfigField("recordTerminals", enabled);
}

// The owner's switch for one PID namespace per agent
// (server/process-isolation.ts), beside the settings in office-config.json.
// An absent switch reads as on.
export function loadProcessIsolation(): boolean {
  return readOfficeConfigRaw().processIsolation !== false;
}

export function saveProcessIsolation(enabled: boolean): void {
  saveOfficeConfigField("processIsolation", enabled);
}

// The owner's switch that labels Claude agents as Isomux traffic
// (CLAUDE_CODE_ENTRYPOINT, server/backends/claude.ts), beside the settings in
// office-config.json. An absent switch reads as off.
export function loadClaudeIsomuxLabel(): boolean {
  return readOfficeConfigRaw().claudeIsomuxLabel === true;
}

export function saveClaudeIsomuxLabel(enabled: boolean): void {
  saveOfficeConfigField("claudeIsomuxLabel", enabled);
}

// The owner's switch for the resume after a usage limit
// (server/limit-resume.ts), beside the settings in office-config.json. An
// absent switch reads as on.
export function loadLimitResume(): boolean {
  return readOfficeConfigRaw().limitResume !== false;
}

export function saveLimitResume(enabled: boolean): void {
  saveOfficeConfigField("limitResume", enabled);
}

// Set once the boot backfill of AgentInfo.officeFreeModel ran (task
// c00b3973), so it never runs again.
export function loadFreeModelMarkBackfillDone(): boolean {
  return readOfficeConfigRaw().freeModelMarkBackfillDone === true;
}

export function saveFreeModelMarkBackfillDone(): void {
  saveOfficeConfigField("freeModelMarkBackfillDone", true);
}

export function loadMemberUsageShare(): number {
  const share = readOfficeConfigRaw().memberUsageShare;
  return validMemberShare(share) ? share : DEFAULT_MEMBER_SHARE;
}

export function saveMemberUsageShare(share: number): void {
  saveOfficeConfigField("memberUsageShare", share);
}

function saveOfficeConfigField(key: string, value: unknown): void {
  try {
    atomicWriteFileSync(
      OFFICE_CONFIG_FILE,
      JSON.stringify({ ...readOfficeConfigRaw(), [key]: value }, null, 2),
    );
  } catch (err) {
    console.error(`Failed to save ${key}:`, err);
  }
}

// The backup settings (server/backup.ts), beside the settings in
// office-config.json. Raw values: backup.ts validates them and fills defaults.
export function loadBackupSettingsRaw(): {
  intervalHours: unknown;
  retention: unknown;
  dir: unknown;
} {
  const raw = readOfficeConfigRaw();
  return {
    intervalHours: raw.backupIntervalHours,
    retention: raw.backupRetention,
    dir: raw.backupDir,
  };
}

// All three in one write. Throws when the write fails, so a save is never
// reported as done when it is not.
export function saveBackupSettingsRaw(settings: {
  intervalHours: number;
  retention: number;
  dir: string | null;
}): void {
  atomicWriteFileSync(
    OFFICE_CONFIG_FILE,
    JSON.stringify(
      {
        ...readOfficeConfigRaw(),
        backupIntervalHours: settings.intervalHours,
        backupRetention: settings.retention,
        backupDir: settings.dir,
      },
      null,
      2,
    ),
  );
}

// The automatic log cleanup settings (server/storage-retention.ts), beside
// the backup settings in office-config.json. Raw values: storage-retention.ts
// validates them and fills defaults.
export function loadLogRetentionRaw(): {
  compressAfterDays: unknown;
  deleteAfterDays: unknown;
} {
  const raw = readOfficeConfigRaw();
  return {
    compressAfterDays: raw.logsCompressAfterDays,
    deleteAfterDays: raw.logsDeleteAfterDays,
  };
}

// Both in one write. Throws when the write fails.
export function saveLogRetentionRaw(settings: {
  compressAfterDays: number;
  deleteAfterDays: number | null;
}): void {
  atomicWriteFileSync(
    OFFICE_CONFIG_FILE,
    JSON.stringify(
      {
        ...readOfficeConfigRaw(),
        logsCompressAfterDays: settings.compressAfterDays,
        logsDeleteAfterDays: settings.deleteAfterDays,
      },
      null,
      2,
    ),
  );
}

// Server/deployment config that shares office-config.json but isn't part of
// the UI-mutated OfficeSettings. Server reads at boot only; writes are
// operator-authored (direct file edit, or future tooling that runs outside
// the agent safety-hook sandbox).

export interface ServerConfig {
  publicOrigin: string | null;
  // `null` means the JSON didn't carry the field at all (legacy / unset).
  // Callers decide the migration default: a present `publicOrigin` implies
  // the operator was on a networked install pre-redesign, so externalAccess
  // should effectively be true.
  externalAccess: boolean | null;
  // Operator/deployment-authored. The server reads this field but never writes
  // it, so Access-pane saves preserve the deployment's bind choice.
  networkBind: "auto" | "loopback" | "all";
  // Operator/deployment-authored, like networkBind: the proxy in front of the
  // office (server/proxy-trust.ts).
  trustedProxy: TrustedProxy;
}

// The keys of office-config.json that belong to the machine, not to the
// office: an office move (server/office-move-swap.ts) keeps the new
// machine's value of each and takes every other key from the old office. A
// new key goes in one of the two lists.
export const OFFICE_CONFIG_BOX_KEYS: readonly string[] = [
  "publicOrigin",
  "externalAccess",
  "networkBind",
  "trustedProxy",
  // A path on this machine.
  "backupDir",
  // A path on this machine (a boot-migration marker of old installs).
  "envFile",
  // Depends on what this machine's kernel allows.
  "processIsolation",
];

/** The keys that move with the office. */
export const OFFICE_CONFIG_OFFICE_KEYS: readonly string[] = [
  "prompt",
  "name",
  "experimental",
  "memberUsageCap",
  "memberUsageShare",
  "providerFallback",
  "recordTerminals",
  "claudeIsomuxLabel",
  "limitResume",
  "voice",
  "freeModelMarkBackfillDone",
  "backupIntervalHours",
  "backupRetention",
  "logsCompressAfterDays",
  "logsDeleteAfterDays",
  "cronjobsPrompt",
];

// Re-read the raw JSON object so save paths can do a read-modify-write that
// preserves unrelated sibling keys (e.g. `publicOrigin` when the UI saves
// prompt/envFile, or vice versa). Always returns a plain object - missing
// file or parse failure both map to `{}`.
function readOfficeConfigRaw(): Record<string, unknown> {
  try {
    if (!existsSync(OFFICE_CONFIG_FILE)) return {};
    const parsed: unknown = JSON.parse(
      readFileSync(OFFICE_CONFIG_FILE, "utf-8"),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

// Read `publicOrigin` + `externalAccess` from office-config.json. Invalid
// values are logged and ignored. publicOrigin must validate as a public
// origin (https://<host> or http://localhost); externalAccess must be a
// boolean. Both fields surface as null when absent so the caller can apply
// migration defaults.
export function loadServerConfig(): ServerConfig {
  const raw = readOfficeConfigRaw();
  let publicOrigin: string | null = null;
  if ("publicOrigin" in raw) {
    const candidate = raw.publicOrigin;
    if (candidate === null) {
      publicOrigin = null;
    } else if (typeof candidate !== "string") {
      console.error(
        "[server-config] publicOrigin in office-config.json is not a string; ignoring",
      );
    } else {
      const normalized = normalizePublicOrigin(candidate);
      if (!normalized) {
        console.error(
          `[server-config] publicOrigin "${candidate}" in office-config.json is not a valid public origin (need https://<host> or http://localhost); ignoring`,
        );
      } else {
        publicOrigin = normalized;
      }
    }
  }
  let externalAccess: boolean | null = null;
  if ("externalAccess" in raw) {
    const candidate = raw.externalAccess;
    if (typeof candidate === "boolean") {
      externalAccess = candidate;
    } else if (candidate !== null) {
      console.error(
        "[server-config] externalAccess in office-config.json is not a boolean; ignoring",
      );
    }
  }
  let networkBind: "auto" | "loopback" | "all" = "auto";
  if ("networkBind" in raw) {
    const candidate = raw.networkBind;
    if (
      candidate === "auto" ||
      candidate === "loopback" ||
      candidate === "all"
    ) {
      networkBind = candidate;
    } else if (candidate !== null) {
      console.error(
        '[server-config] networkBind in office-config.json must be "auto", "loopback", or "all"; using auto',
      );
    }
  }
  let trustedProxy: TrustedProxy = "none";
  if ("trustedProxy" in raw) {
    const candidate = raw.trustedProxy;
    if (TRUSTED_PROXY_VALUES.includes(candidate as TrustedProxy)) {
      trustedProxy = candidate as TrustedProxy;
    } else if (candidate !== null) {
      console.error(
        '[server-config] trustedProxy in office-config.json must be "none", "same-host", or "load-balancer"; using none',
      );
    }
  }
  return { publicOrigin, externalAccess, networkBind, trustedProxy };
}

// Persist `publicOrigin` and `externalAccess` to office-config.json,
// preserving all other keys. Validates publicOrigin so callers fail loudly
// rather than write a value the server would silently drop. externalAccess
// is plain boolean storage; null means "remove the field" so loadServerConfig
// returns to the unset state.
export function saveServerConfig(
  config: Pick<ServerConfig, "publicOrigin" | "externalAccess">,
) {
  let nextOrigin: string | null;
  if (config.publicOrigin === null) {
    nextOrigin = null;
  } else {
    const normalized = normalizePublicOrigin(config.publicOrigin);
    if (!normalized) {
      throw new Error(
        `invalid publicOrigin: ${config.publicOrigin} (need https://<host> or http://localhost)`,
      );
    }
    nextOrigin = normalized;
  }
  const merged: Record<string, unknown> = {
    ...readOfficeConfigRaw(),
    publicOrigin: nextOrigin,
  };
  if (config.externalAccess === null) {
    delete merged.externalAccess;
  } else {
    merged.externalAccess = config.externalAccess;
  }
  atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(merged, null, 2));
}
