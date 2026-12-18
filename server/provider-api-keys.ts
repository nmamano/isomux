// The Claude API keys set on the Model providers page (task 2abdc171 part 2,
// GitHub #120): a member's own key and the office's key. A key here is the
// chosen sign-in of the scope it belongs to, and the engine signs in with it
// (API billing). It is not a variable: only the Claude engine env gets it,
// through the env builder's claude option (env-loader.ts), under the private
// name CLAUDE_PROVIDER_KEY_ENV. A variable key stays for commands only.
//
// Files: STATE_ROOT/provider-keys/claude/office.key and
// STATE_ROOT/provider-keys/claude/users/<userId>.key, mode 0600, in folders
// with mode 0700, written atomically. The file holds the key and nothing
// else. BACKEND_CREDENTIAL_PATHS keeps both out of agent reads and backups.

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { STATE_ROOT } from "./config.ts";
import { atomicWriteFileSync } from "./persistence.ts";

export const PROVIDER_KEYS_DIR = join(STATE_ROOT, "provider-keys");
const CLAUDE_KEYS_DIR = join(PROVIDER_KEYS_DIR, "claude");

const SAFE_USER_ID = /^[a-zA-Z0-9_-]+$/;

// Who a key belongs to.
export type ProviderApiKeyOwner = { office: true } | { userId: string };

// The longest key the store takes.
export const PROVIDER_API_KEY_MAX_LENGTH = 512;

// Whitespace or a control character (C0, DEL, C1).
// eslint-disable-next-line no-control-regex
const REFUSED_CHARACTER = /[\s\u0000-\u001f\u007f-\u009f]/;

// Null when `key` is a key the store takes: 1 to 512 characters, no
// whitespace and no control character. Else the error code.
export function providerApiKeyProblem(key: unknown): "invalid_api_key" | null {
  return typeof key === "string" &&
    key.length > 0 &&
    key.length <= PROVIDER_API_KEY_MAX_LENGTH &&
    !REFUSED_CHARACTER.test(key)
    ? null
    : "invalid_api_key";
}

// The path of the owner's key file.
export function providerApiKeyPath(owner: ProviderApiKeyOwner): string {
  if ("office" in owner) return join(CLAUDE_KEYS_DIR, "office.key");
  if (!SAFE_USER_ID.test(owner.userId))
    throw new Error("Invalid user id for a provider API key");
  return join(CLAUDE_KEYS_DIR, "users", `${owner.userId}.key`);
}

// The owner's Claude key, or null when none is saved.
export function readProviderApiKey(owner: ProviderApiKeyOwner): string | null {
  let text: string;
  try {
    text = readFileSync(providerApiKeyPath(owner), "utf8");
  } catch {
    return null;
  }
  const key = text.trim();
  return providerApiKeyProblem(key) === null ? key : null;
}

// Saves the owner's Claude key. Throws on a key providerApiKeyProblem
// refuses; the error never holds the key.
export function saveProviderApiKey(
  owner: ProviderApiKeyOwner,
  key: string,
): void {
  if (providerApiKeyProblem(key) !== null)
    throw new Error(
      "An API key is 1 to 512 characters, with no spaces or control characters.",
    );
  const path = providerApiKeyPath(owner);
  for (const dir of [PROVIDER_KEYS_DIR, CLAUDE_KEYS_DIR, dirname(path)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  atomicWriteFileSync(path, key, 0o600);
}

// Removes the owner's Claude key. True when a key was there.
export function removeProviderApiKey(owner: ProviderApiKeyOwner): boolean {
  const had = readProviderApiKey(owner) !== null;
  rmSync(providerApiKeyPath(owner), { force: true });
  return had;
}

// The members with a key file (the boot sweep of removed ids).
export function providerApiKeyUserIds(): string[] {
  let names: string[];
  try {
    names = readdirSync(join(CLAUDE_KEYS_DIR, "users"));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".key"))
    .map((name) => name.slice(0, -".key".length))
    .filter((id) => SAFE_USER_ID.test(id));
}
