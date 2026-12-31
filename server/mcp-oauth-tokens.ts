// The access tokens of OAuth MCP servers (integrations loop, slice A2b), in
// memory only: the refresh token is the stored secret, and a restart gets a
// new access token from it. One cache for the process, because the agents'
// headers (server/mcp-servers.ts) and the flow (server/mcp-oauth.ts) read it
// through separate store instances.
//
// A token is keyed by scope, name and server URL: a token issued for one URL
// is never sent to another, even after an update moves the registration.

import type { SecretScope } from "./secret-store.ts";

interface CachedToken {
  accessToken: string;
  // Epoch ms; null when the authorization server gave no expiry.
  expiresAt: number | null;
}

const tokens = new Map<string, CachedToken>();
// Registrations whose authorization server refused the refresh token.
const signInNeeded = new Set<string>();

function scopeKey(scope: SecretScope): string {
  return scope.kind === "office" ? "office" : `user:${scope.userId}`;
}

function scopeOfKey(key: string): SecretScope {
  return key === "office"
    ? { kind: "office" }
    : { kind: "user", userId: key.slice("user:".length) };
}

export function oauthTokenKey(
  scope: SecretScope,
  name: string,
  url: string,
): string {
  return `${scopeKey(scope)}\n${name}\n${url}`;
}

function registrationPrefix(scope: SecretScope, name: string): string {
  return `${scopeKey(scope)}\n${name}\n`;
}

// The access token, or null when there is none for this URL or it expired.
export function oauthAccessToken(
  scope: SecretScope,
  name: string,
  url: string,
  now: number = Date.now(),
): string | null {
  const cached = tokens.get(oauthTokenKey(scope, name, url));
  if (!cached) return null;
  if (cached.expiresAt !== null && cached.expiresAt <= now) return null;
  return cached.accessToken;
}

export function oauthTokenExpiry(
  scope: SecretScope,
  name: string,
  url: string,
): number | null | undefined {
  return tokens.get(oauthTokenKey(scope, name, url))?.expiresAt;
}

// Every cached access token, for the secret proxy (secret-proxy/runtime.ts,
// GitHub #77): a session's header carries a placeholder, and the proxy swaps
// in the token that is current at the request. Expired tokens stay in the
// list: a token leaves only through a change that notifies, so the set the
// proxy and agent environments see never moves with the clock alone.
export function listOAuthAccessTokens(): {
  scope: SecretScope;
  name: string;
  url: string;
  accessToken: string;
}[] {
  const out: {
    scope: SecretScope;
    name: string;
    url: string;
    accessToken: string;
  }[] = [];
  for (const [key, cached] of tokens) {
    // The key is `${scopeKey}\n${name}\n${url}`: a name has no line break
    // (the field rules), and a normalized URL has none either.
    const first = key.indexOf("\n");
    const second = key.indexOf("\n", first + 1);
    out.push({
      scope: scopeOfKey(key.slice(0, first)),
      name: key.slice(first + 1, second),
      url: key.slice(second + 1),
      accessToken: cached.accessToken,
    });
  }
  return out;
}

// Called once after each change to the cached tokens, when the change is
// complete: the secret proxy follows them (GitHub #77). A listener that
// throws does not stop the change.
const listeners = new Set<() => void>();

export function onOAuthTokensChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      console.warn("[mcp] oauth_tokens_listener_failed");
    }
  }
}

export function setOAuthAccessToken(
  scope: SecretScope,
  name: string,
  url: string,
  token: CachedToken,
): void {
  drop(scope, name);
  tokens.set(oauthTokenKey(scope, name, url), token);
  notify();
}

export function markOAuthSignInNeeded(scope: SecretScope, name: string): void {
  drop(scope, name);
  signInNeeded.add(registrationPrefix(scope, name));
  notify();
}

export function oauthSignInNeeded(scope: SecretScope, name: string): boolean {
  return signInNeeded.has(registrationPrefix(scope, name));
}

// The registrations whose sign-in is lost.
export function listOAuthSignInNeeded(): {
  scope: SecretScope;
  name: string;
}[] {
  return [...signInNeeded].map((prefix) => {
    const [scope, name] = prefix.split("\n");
    return { scope: scopeOfKey(scope), name };
  });
}

// What the office knows of a registration's sign-in. "unknown": a sign-in is
// stored, and no refresh has answered since the boot (the tokens and the
// refusals are in memory only), so nothing shows whether it still works.
export type OAuthSignInState = "good" | "needed" | "unknown";

// `signedIn`: a refresh token is stored (McpServerWire).
export function oauthSignInState(
  scope: SecretScope,
  name: string,
  url: string,
  signedIn: boolean,
  now: number = Date.now(),
): OAuthSignInState {
  if (oauthSignInNeeded(scope, name)) return "needed";
  // Also without a refresh token: some providers give none.
  if (oauthAccessToken(scope, name, url, now)) return "good";
  if (!signedIn) return "needed";
  // An expired token: its refresh got no answer, which is no refusal.
  return tokens.has(oauthTokenKey(scope, name, url)) ? "good" : "unknown";
}

// No notification: each public change notifies once, when it is complete,
// so a renewal never shows the proxy a registration without a token.
function drop(scope: SecretScope, name: string): void {
  const prefix = registrationPrefix(scope, name);
  for (const key of tokens.keys())
    if (key.startsWith(prefix)) tokens.delete(key);
  signInNeeded.delete(prefix);
}

// Every token of a registration, whatever its URL, and its sign-in mark.
export function dropOAuthTokens(scope: SecretScope, name: string): void {
  drop(scope, name);
  notify();
}

// Every token and sign-in mark of a scope: the member left the office.
export function dropOAuthTokensOfScope(scope: SecretScope): void {
  const prefix = `${scopeKey(scope)}\n`;
  for (const key of tokens.keys())
    if (key.startsWith(prefix)) tokens.delete(key);
  for (const key of signInNeeded)
    if (key.startsWith(prefix)) signInNeeded.delete(key);
  notify();
}

// Tests only. Notifies no listener.
export function resetOAuthTokens(): void {
  tokens.clear();
  signInNeeded.clear();
}
