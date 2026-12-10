// App access: the OAuth 2.1 grants that let an outside app (Claude, ChatGPT,
// an agent) use the Isomux Cloud MCP at /mcp for one account (task 9889a8f9).
//
// The web tier is the authorization server: the consent page calls
// createGrant, the token endpoint exchangeCode and refreshTokens, the
// revocation endpoint revokeToken, /mcp resolveAccessToken and recordAppCall,
// and the account page grantsForAccount and revokeGrantFor. Tables in
// app-access-ddl.ts.
//
// Tokens and codes are random; only their sha256 is stored. PKCE is S256 only.
// A grant ends at its absolute end, after its refresh idle time, at a revoke,
// when a rotated refresh token is used again, and when the account's session
// epoch moves past the one the grant was made at (an email change or a Google
// sign-in removal).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

/** The scopes this build offers. S2 and S3 add "offices" and "license". */
export const APP_SCOPES = ["read"] as const;
export type AppScope = (typeof APP_SCOPES)[number];

/** Token prefix: Isomux MCP credential. */
export const APP_TOKEN_PREFIX = "imc_";
/** A token or code: the prefix and 32 random bytes, base64url. */
export const APP_TOKEN_SHAPE = /^imc_[A-Za-z0-9_-]{43}$/;

export const APP_CODE_TTL_MS = 60_000;
export const APP_ACCESS_TTL_MS = 60 * 60_000;
export const APP_REFRESH_IDLE_MS = 30 * 24 * 60 * 60_000;
export const APP_GRANT_MAX_MS = 90 * 24 * 60 * 60_000;
/** resolveAccessToken writes last_used_at at most this often per grant. */
export const APP_LAST_USED_EVERY_MS = 60_000;

/** The app as its client metadata document described it (client-metadata.ts). */
export interface AppClient {
  /** The document URL. */
  clientId: string;
  /** Trimmed, control characters removed, at most 100 characters. */
  name: string;
  /** The document URL's host, which the consent page and account page show. */
  host: string;
}

export interface CreateGrantInput {
  accountId: string;
  client: AppClient;
  /** Already matched against the document's redirect_uris. */
  redirectUri: string;
  scopes: readonly AppScope[];
  /** base64url(sha256(verifier)), 43 characters. */
  codeChallenge: string;
  /** The protected resource the code is for: <origin>/mcp. */
  resource: string;
}

export type CreateGrantResult =
  | { ok: true; code: string; grantId: string }
  | { ok: false; reason: "no_account" };

export interface AppTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds, for the token response's expires_in. */
  expiresIn: number;
  scopes: AppScope[];
}

/** The token endpoint's error codes (RFC 6749 5.2). */
export type TokenError = "invalid_request" | "invalid_grant";

export type TokenResult =
  { ok: true; tokens: AppTokens } | { ok: false; error: TokenError };

export interface ExchangeCodeInput {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  /** Absent when the client sent none; else it must equal the code's. */
  resource?: string;
}

export interface RefreshInput {
  refreshToken: string;
  clientId: string;
  resource?: string;
}

/** What /mcp acts as. */
export interface AppCaller {
  accountId: string;
  grantId: string;
  clientId: string;
  scopes: AppScope[];
}

/** One row of the account page's "Apps with access". */
export interface AppGrantView {
  grantId: string;
  clientName: string;
  clientHost: string;
  scopes: AppScope[];
  createdAt: number;
  lastUsedAt: number | null;
}

export type RevokeGrantResult =
  { ok: true } | { ok: false; reason: "not_found" };

export type AppCallOutcome = "succeeded" | "failed";

/** Store the consent and its authorization code. Audited app.granted. */
export async function createGrant(
  store: Store,
  input: CreateGrantInput,
): Promise<CreateGrantResult> {
  return store.tx(async () => {
    const account = await store.sqlGet<{ session_epoch: number | string }>(
      "select session_epoch from accounts where id = $1",
      [input.accountId],
    );
    if (!account) return { ok: false, reason: "no_account" } as const;
    const now = store.now();
    const grantId = `grant_${randomBytes(16).toString("hex")}`;
    const code = newSecret();
    await store.sqlRun(
      "insert into app_grants (id, account_id, client_id, client_name, client_host, " +
        "scopes, session_epoch, created_at, last_used_at, refresh_idle_until, expires_at, revoked_at) " +
        "values ($1, $2, $3, $4, $5, $6, $7, $8, null, $9, $10, null)",
      [
        grantId,
        input.accountId,
        input.client.clientId,
        input.client.name,
        input.client.host,
        input.scopes.join(" "),
        Number(account.session_epoch),
        now,
        now + APP_REFRESH_IDLE_MS,
        now + APP_GRANT_MAX_MS,
      ],
    );
    await store.sqlRun(
      "insert into app_codes (code_hash, grant_id, redirect_uri, code_challenge, resource, expires_at, used_at) " +
        "values ($1, $2, $3, $4, $5, $6, null)",
      [
        hashSecret(code),
        grantId,
        input.redirectUri,
        input.codeChallenge,
        input.resource,
        now + APP_CODE_TTL_MS,
      ],
    );
    await store.appendAudit({
      actor: `account:${input.accountId}`,
      instance_id: null,
      action: "app.granted",
      target: `grant:${grantId}`,
      outcome: "succeeded",
      detail: `client ${input.client.clientId}`,
    });
    return { ok: true, code, grantId } as const;
  });
}

/** Spend a code once for an access and a refresh token. A refused exchange
 * (wrong verifier, redirect, client or resource) leaves the code unspent. */
export async function exchangeCode(
  store: Store,
  input: ExchangeCodeInput,
): Promise<TokenResult> {
  if (
    !input.code ||
    !input.codeVerifier ||
    !input.redirectUri ||
    !input.clientId
  )
    return { ok: false, error: "invalid_request" };
  if (!VERIFIER_SHAPE.test(input.codeVerifier))
    return { ok: false, error: "invalid_grant" };
  return store.tx(async () => {
    const now = store.now();
    const code = await store.sqlGet<CodeRow>(
      "select c.grant_id, c.redirect_uri, c.code_challenge, c.resource, c.expires_at, c.used_at, " +
        GRANT_COLUMNS +
        " from app_codes c join app_grants g on g.id = c.grant_id " +
        "join accounts a on a.id = g.account_id where c.code_hash = $1 for update of c",
      [hashSecret(input.code)],
    );
    if (!code) return invalidGrant();
    if (code.used_at !== null || now >= Number(code.expires_at))
      return invalidGrant();
    if (
      code.client_id !== input.clientId ||
      code.redirect_uri !== input.redirectUri ||
      (input.resource !== undefined && input.resource !== code.resource) ||
      !sameText(s256(input.codeVerifier), code.code_challenge)
    )
      return invalidGrant();
    if (!grantIsLive(code, now)) return invalidGrant();
    await store.sqlRun(
      "update app_codes set used_at = $1 where code_hash = $2",
      [now, hashSecret(input.code)],
    );
    await store.sqlRun(
      "update app_grants set refresh_idle_until = $1 where id = $2",
      [
        Math.min(now + APP_REFRESH_IDLE_MS, Number(code.expires_at_grant)),
        code.id,
      ],
    );
    return { ok: true, tokens: await issueTokens(store, code, now) } as const;
  });
}

/** Rotate a refresh token. A rotated token used again revokes the grant
 * (audited app.revoked, detail "reuse"). */
export async function refreshTokens(
  store: Store,
  input: RefreshInput,
): Promise<TokenResult> {
  if (!input.refreshToken || !input.clientId)
    return { ok: false, error: "invalid_request" };
  return store.tx(async () => {
    const now = store.now();
    const token = await store.sqlGet<TokenRow>(
      "select t.kind, t.expires_at, t.rotated_at, " +
        GRANT_COLUMNS +
        " from app_tokens t join app_grants g on g.id = t.grant_id " +
        "join accounts a on a.id = g.account_id where t.token_hash = $1 for update of t, g",
      [hashSecret(input.refreshToken)],
    );
    if (!token || token.kind !== "refresh") return invalidGrant();
    if (token.client_id !== input.clientId) return invalidGrant();
    if (token.rotated_at !== null) {
      if (token.revoked_at === null)
        await endGrant(store, token.id, now, `app:${token.id}`, "reuse");
      return invalidGrant();
    }
    if (!grantIsLive(token, now) || now >= Number(token.expires_at))
      return invalidGrant();
    if (input.resource !== undefined) {
      const resource = await store.sqlGet<{ resource: string }>(
        "select resource from app_codes where grant_id = $1 limit 1",
        [token.id],
      );
      if (resource?.resource !== input.resource) return invalidGrant();
    }
    await store.sqlRun(
      "update app_tokens set rotated_at = $1 where token_hash = $2",
      [now, hashSecret(input.refreshToken)],
    );
    await store.sqlRun(
      "update app_grants set refresh_idle_until = $1 where id = $2",
      [
        Math.min(now + APP_REFRESH_IDLE_MS, Number(token.expires_at_grant)),
        token.id,
      ],
    );
    return { ok: true, tokens: await issueTokens(store, token, now) } as const;
  });
}

/** RFC 7009: an access or refresh token ends its whole grant. An unknown
 * token changes nothing. Audited app.revoked when a grant ends. */
export async function revokeToken(store: Store, token: string): Promise<void> {
  if (!token) return;
  await store.tx(async () => {
    const row = await store.sqlGet<{ grant_id: string; revoked_at: unknown }>(
      "select t.grant_id, g.revoked_at from app_tokens t " +
        "join app_grants g on g.id = t.grant_id where t.token_hash = $1 for update of g",
      [hashSecret(token)],
    );
    if (!row || row.revoked_at !== null) return;
    await endGrant(
      store,
      row.grant_id,
      store.now(),
      `app:${row.grant_id}`,
      "token",
    );
  });
}

/** The caller behind a bearer, or null when the token is unknown, expired,
 * of the refresh kind, or its grant ended. */
export async function resolveAccessToken(
  store: Store,
  bearer: string,
): Promise<AppCaller | null> {
  if (!APP_TOKEN_SHAPE.test(bearer)) return null;
  const now = store.now();
  const row = await store.sqlGet<TokenRow>(
    "select t.kind, t.expires_at, t.rotated_at, " +
      GRANT_COLUMNS +
      " from app_tokens t join app_grants g on g.id = t.grant_id " +
      "join accounts a on a.id = g.account_id where t.token_hash = $1",
    [hashSecret(bearer)],
  );
  if (!row || row.kind !== "access") return null;
  if (now >= Number(row.expires_at) || !grantIsLive(row, now)) return null;
  const lastUsed = row.last_used_at === null ? null : Number(row.last_used_at);
  if (lastUsed === null || now - lastUsed >= APP_LAST_USED_EVERY_MS) {
    await store.sqlRun(
      "update app_grants set last_used_at = $1 where id = $2 and " +
        "(last_used_at is null or last_used_at <= $3)",
      [now, row.id, now - APP_LAST_USED_EVERY_MS],
    );
  }
  return {
    accountId: row.account_id,
    grantId: row.id,
    clientId: row.client_id,
    scopes: scopesOf(row.scopes),
  };
}

/** The account's live grants that an app has used (a code exchanged), newest
 * first. */
export async function grantsForAccount(
  store: Store,
  accountId: string,
): Promise<AppGrantView[]> {
  const now = store.now();
  const rows = await store.sqlAll<GrantRow>(
    "select " +
      GRANT_COLUMNS +
      " from app_grants g join accounts a on a.id = g.account_id " +
      "where g.account_id = $1 and g.revoked_at is null and " +
      "exists (select 1 from app_tokens t where t.grant_id = g.id) " +
      "order by g.created_at desc, g.id",
    [accountId],
  );
  return rows
    .filter((row) => grantIsLive(row, now))
    .map((row) => ({
      grantId: row.id,
      clientName: row.client_name,
      clientHost: row.client_host,
      scopes: scopesOf(row.scopes),
      createdAt: Number(row.created_at),
      lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    }));
}

/** The account page's Revoke. A grant of another account, or none, is
 * not_found. Audited app.revoked. */
export async function revokeGrantFor(
  store: Store,
  accountId: string,
  grantId: string,
): Promise<RevokeGrantResult> {
  return store.tx(async () => {
    const row = await store.sqlGet<{ revoked_at: unknown }>(
      "select revoked_at from app_grants where id = $1 and account_id = $2 for update",
      [grantId, accountId],
    );
    if (!row || row.revoked_at !== null)
      return { ok: false, reason: "not_found" } as const;
    await endGrant(
      store,
      grantId,
      store.now(),
      `account:${accountId}`,
      "account",
    );
    return { ok: true } as const;
  });
}

/** One MCP tool call: audit app.call, actor "app:<grantId>", target the tool,
 * detail the grant id and client id. */
export async function recordAppCall(
  store: Store,
  caller: AppCaller,
  tool: string,
  outcome: AppCallOutcome,
): Promise<void> {
  await store.tx(() =>
    store.appendAudit({
      actor: `app:${caller.grantId}`,
      instance_id: null,
      action: "app.call",
      target: tool,
      outcome,
      detail: `grant ${caller.grantId} client ${caller.clientId}`,
    }),
  );
}

// ------------------------------------------------------------- internals

/** RFC 7636: 43 to 128 unreserved characters. */
const VERIFIER_SHAPE = /^[A-Za-z0-9._~-]{43,128}$/;

/** The grant's columns (g) and the account's current epoch (a), for every
 * query that decides whether a grant is live. */
const GRANT_COLUMNS =
  "g.id, g.account_id, g.client_id, g.client_name, g.client_host, g.scopes, " +
  "g.session_epoch, g.created_at, g.last_used_at, g.refresh_idle_until, " +
  "g.expires_at as expires_at_grant, g.revoked_at, a.session_epoch as account_epoch";

interface GrantRow {
  id: string;
  account_id: string;
  client_id: string;
  client_name: string;
  client_host: string;
  scopes: string;
  session_epoch: number | string;
  created_at: number | string;
  last_used_at: number | string | null;
  refresh_idle_until: number | string;
  expires_at_grant: number | string;
  revoked_at: number | string | null;
  account_epoch: number | string;
}

interface CodeRow extends GrantRow {
  grant_id: string;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  expires_at: number | string;
  used_at: number | string | null;
}

interface TokenRow extends GrantRow {
  kind: "access" | "refresh";
  expires_at: number | string;
  rotated_at: number | string | null;
}

function newSecret(): string {
  return `${APP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function invalidGrant(): TokenResult {
  return { ok: false, error: "invalid_grant" };
}

function scopesOf(text: string): AppScope[] {
  return text
    .split(" ")
    .filter((scope): scope is AppScope =>
      (APP_SCOPES as readonly string[]).includes(scope),
    );
}

/** Not revoked, before its absolute and idle ends, and made at the account's
 * current session epoch. */
function grantIsLive(row: GrantRow, now: number): boolean {
  return (
    row.revoked_at === null &&
    now < Number(row.expires_at_grant) &&
    now < Number(row.refresh_idle_until) &&
    Number(row.session_epoch) === Number(row.account_epoch)
  );
}

async function issueTokens(
  store: Store,
  grant: GrantRow,
  now: number,
): Promise<AppTokens> {
  const accessToken = newSecret();
  const refreshToken = newSecret();
  const grantEnd = Number(grant.expires_at_grant);
  await store.sqlRun(
    "insert into app_tokens (token_hash, grant_id, kind, created_at, expires_at, rotated_at) " +
      "values ($1, $2, 'access', $3, $4, null), ($5, $2, 'refresh', $3, $6, null)",
    [
      hashSecret(accessToken),
      grant.id,
      now,
      Math.min(now + APP_ACCESS_TTL_MS, grantEnd),
      hashSecret(refreshToken),
      grantEnd,
    ],
  );
  return {
    accessToken,
    refreshToken,
    expiresIn: Math.floor(
      (Math.min(now + APP_ACCESS_TTL_MS, grantEnd) - now) / 1000,
    ),
    scopes: scopesOf(grant.scopes),
  };
}

async function endGrant(
  store: Store,
  grantId: string,
  now: number,
  actor: string,
  why: "reuse" | "token" | "account",
): Promise<void> {
  await store.sqlRun(
    "update app_grants set revoked_at = $1 where id = $2 and revoked_at is null",
    [now, grantId],
  );
  await store.appendAudit({
    actor,
    instance_id: null,
    action: "app.revoked",
    target: `grant:${grantId}`,
    outcome: "succeeded",
    detail: why,
  });
}
