// The Claude and Codex API keys set on the Model providers page (tasks
// 2abdc171 and b34bf45c, GitHub #120): a member's own key and the office's
// key, per engine. A key here is the chosen sign-in of the scope it belongs
// to, and the engine signs in with it (API billing). It is not a variable:
// only the engine env of its provider gets it, through the env builder's
// provider option (env-loader.ts), under the engine's private name
// (CLAUDE_PROVIDER_KEY_ENV, CODEX_PROVIDER_KEY_ENV), and the agents' shell
// commands do not get it (each engine-env.ts says how, and the limit). A
// variable key is for commands only.
//
// Files: STATE_ROOT/provider-keys/<provider>/office.key and
// STATE_ROOT/provider-keys/<provider>/users/<userId>.key, mode 0600, in
// folders with mode 0700, written atomically. The file holds the key and
// nothing else. BACKEND_CREDENTIAL_PATHS keeps them out of agent reads and
// backups.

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

// The engines with a key on the Model providers page.
export type ProviderApiKeyProvider = "claude" | "codex";
export const PROVIDER_API_KEY_PROVIDERS: readonly ProviderApiKeyProvider[] = [
  "claude",
  "codex",
];

function keysDir(provider: ProviderApiKeyProvider): string {
  return join(PROVIDER_KEYS_DIR, provider);
}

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
export function providerApiKeyPath(
  provider: ProviderApiKeyProvider,
  owner: ProviderApiKeyOwner,
): string {
  if ("office" in owner) return join(keysDir(provider), "office.key");
  if (!SAFE_USER_ID.test(owner.userId))
    throw new Error("Invalid user id for a provider API key");
  return join(keysDir(provider), "users", `${owner.userId}.key`);
}

// The owner's key for the engine, or null when none is saved.
export function readProviderApiKey(
  provider: ProviderApiKeyProvider,
  owner: ProviderApiKeyOwner,
): string | null {
  let text: string;
  try {
    text = readFileSync(providerApiKeyPath(provider, owner), "utf8");
  } catch {
    return null;
  }
  const key = text.trim();
  return providerApiKeyProblem(key) === null ? key : null;
}

// Saves the owner's key for the engine. Throws on a key
// providerApiKeyProblem refuses; the error never holds the key.
export function saveProviderApiKey(
  provider: ProviderApiKeyProvider,
  owner: ProviderApiKeyOwner,
  key: string,
): void {
  if (providerApiKeyProblem(key) !== null)
    throw new Error(
      "An API key is 1 to 512 characters, with no spaces or control characters.",
    );
  const path = providerApiKeyPath(provider, owner);
  for (const dir of [PROVIDER_KEYS_DIR, keysDir(provider), dirname(path)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  atomicWriteFileSync(path, key, 0o600);
}

// Removes the owner's key for the engine. True when a key was there.
export function removeProviderApiKey(
  provider: ProviderApiKeyProvider,
  owner: ProviderApiKeyOwner,
): boolean {
  const had = readProviderApiKey(provider, owner) !== null;
  rmSync(providerApiKeyPath(provider, owner), { force: true });
  return had;
}

// The members with a key file, per engine (the boot sweep of removed ids).
export function providerApiKeyUserIds(): {
  provider: ProviderApiKeyProvider;
  userId: string;
}[] {
  const found: { provider: ProviderApiKeyProvider; userId: string }[] = [];
  for (const provider of PROVIDER_API_KEY_PROVIDERS) {
    let names: string[];
    try {
      names = readdirSync(join(keysDir(provider), "users"));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".key")) continue;
      const userId = name.slice(0, -".key".length);
      if (SAFE_USER_ID.test(userId)) found.push({ provider, userId });
    }
  }
  return found;
}
