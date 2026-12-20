// The Claude cloud routes of the Model providers page (task e1aabe70):
// Amazon Bedrock or Google Vertex AI, a member's own and the office's. Like
// the API key (provider-api-keys.ts), an entry is the chosen route of the
// scope it belongs to, and only the Claude engine gets its credential
// (env-loader.ts, the provider option; backends/claude/engine-env.ts, the
// move). Variables never select a cloud.
//
// Files: STATE_ROOT/provider-keys/claude-cloud/office.json and
// STATE_ROOT/provider-keys/claude-cloud/users/<userId>.json, mode 0600, in
// folders with mode 0700, written atomically. BACKEND_CREDENTIAL_PATHS keeps
// them out of agent reads and backups. No error or log line carries a
// credential or a parser message.

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ClaudeCloudEntry } from "../shared/types.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import { PROVIDER_KEYS_DIR } from "./provider-api-keys.ts";
import type { ProviderApiKeyOwner } from "./provider-api-keys.ts";

export const CLAUDE_CLOUD_DIR = join(PROVIDER_KEYS_DIR, "claude-cloud");

const SAFE_USER_ID = /^[a-zA-Z0-9_-]+$/;

// The CLI's own region rule (claude-install-check.ts awsRegion); "global"
// passes, as Vertex takes it.
const REGION = /^[a-z]{2,}(?:-[a-z0-9]+){0,4}$/i;
// Google's project id rule: 6 to 30 characters.
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const ACCESS_KEY_ID = /^[A-Z0-9]{16,128}$/;
// eslint-disable-next-line no-control-regex
const REFUSED_CHARACTER = /[\s\u0000-\u001f\u007f-\u009f]/;
const SECRET_MAX_LENGTH = 8192;
const SERVICE_ACCOUNT_MAX_BYTES = 16 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Exactly these fields, no other.
function hasFields(value: Record<string, unknown>, names: string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === names.length && names.every((n) => n in value);
}

function secret(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= SECRET_MAX_LENGTH &&
    !REFUSED_CHARACTER.test(value)
  );
}

function region(value: unknown): boolean {
  return typeof value === "string" && REGION.test(value);
}

// A service account key: a JSON object of type "service_account" with a
// client email and a private key. The parser's message is never kept.
function serviceAccount(value: unknown): boolean {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value) > SERVICE_ACCOUNT_MAX_BYTES
  )
    return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  return (
    isObject(parsed) &&
    parsed.type === "service_account" &&
    typeof parsed.client_email === "string" &&
    parsed.client_email.length > 0 &&
    typeof parsed.private_key === "string" &&
    parsed.private_key.length > 0
  );
}

function bedrockCredential(value: unknown): boolean {
  if (!isObject(value)) return false;
  switch (value.kind) {
    case "bedrock_api_key":
      return hasFields(value, ["kind", "apiKey"]) && secret(value.apiKey);
    case "access_key":
      return (
        hasFields(value, ["kind", "accessKeyId", "secretAccessKey"]) &&
        typeof value.accessKeyId === "string" &&
        ACCESS_KEY_ID.test(value.accessKeyId) &&
        secret(value.secretAccessKey)
      );
    case "machine":
      return hasFields(value, ["kind"]);
    default:
      return false;
  }
}

function vertexCredential(value: unknown): boolean {
  if (!isObject(value)) return false;
  switch (value.kind) {
    case "service_account":
      return hasFields(value, ["kind", "json"]) && serviceAccount(value.json);
    case "machine":
      return hasFields(value, ["kind"]);
    default:
      return false;
  }
}

// Null when `value` is an entry the store takes. Else the error code.
export function claudeCloudEntryProblem(
  value: unknown,
): "invalid_cloud_entry" | null {
  if (!isObject(value)) return "invalid_cloud_entry";
  if (value.cloud === "bedrock")
    return hasFields(value, ["cloud", "region", "credential"]) &&
      region(value.region) &&
      bedrockCredential(value.credential)
      ? null
      : "invalid_cloud_entry";
  if (value.cloud === "vertex")
    return hasFields(value, ["cloud", "projectId", "region", "credential"]) &&
      typeof value.projectId === "string" &&
      PROJECT_ID.test(value.projectId) &&
      region(value.region) &&
      vertexCredential(value.credential)
      ? null
      : "invalid_cloud_entry";
  return "invalid_cloud_entry";
}

// The path of the owner's entry file.
export function claudeCloudEntryPath(owner: ProviderApiKeyOwner): string {
  if ("office" in owner) return join(CLAUDE_CLOUD_DIR, "office.json");
  if (!SAFE_USER_ID.test(owner.userId))
    throw new Error("Invalid user id for a Claude cloud entry");
  return join(CLAUDE_CLOUD_DIR, "users", `${owner.userId}.json`);
}

// The owner's entry, or null when none is saved or the file fails the check.
export function readClaudeCloudEntry(
  owner: ProviderApiKeyOwner,
): ClaudeCloudEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(claudeCloudEntryPath(owner), "utf8"));
  } catch {
    return null;
  }
  return claudeCloudEntryProblem(value) === null
    ? (value as ClaudeCloudEntry)
    : null;
}

// Saves the owner's entry. Throws on an entry claudeCloudEntryProblem
// refuses; the error never holds a credential.
export function saveClaudeCloudEntry(
  owner: ProviderApiKeyOwner,
  entry: ClaudeCloudEntry,
): void {
  if (claudeCloudEntryProblem(entry) !== null)
    throw new Error("The Bedrock or Vertex AI settings are not valid.");
  const path = claudeCloudEntryPath(owner);
  for (const dir of [PROVIDER_KEYS_DIR, CLAUDE_CLOUD_DIR, dirname(path)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  atomicWriteFileSync(path, JSON.stringify(entry), 0o600);
}

// Removes the owner's entry. True when one was there.
export function removeClaudeCloudEntry(owner: ProviderApiKeyOwner): boolean {
  const had = readClaudeCloudEntry(owner) !== null;
  rmSync(claudeCloudEntryPath(owner), { force: true });
  return had;
}

// The members with an entry file (the boot sweep of removed ids).
export function claudeCloudEntryUserIds(): string[] {
  let names: string[];
  try {
    names = readdirSync(join(CLAUDE_CLOUD_DIR, "users"));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter((userId) => SAFE_USER_ID.test(userId));
}
