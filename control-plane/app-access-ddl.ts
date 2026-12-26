// The tables of app access: the OAuth grants that let an outside app (Claude,
// ChatGPT, an agent) use the Isomux Cloud MCP at /mcp for one account (task
// 9889a8f9). Kept out of store-schema.ts for its size. store-schema.ts splices
// APP_ACCESS_DDL into SCHEMA, and bootstrap.ts migrateAppAccessTables runs it
// on an existing database.

/** The tables APP_ACCESS_DDL creates, for store-schema.ts PRODUCT_TABLES. */
export const APP_ACCESS_TABLES = [
  "app_grants",
  "app_codes",
  "app_tokens",
] as const;

/**
 * app_grants: one consent. The account let the app at client_id (a client
 * metadata document URL) use the scopes. client_name is what the document
 * said at consent, shown on the account page beside client_host; it is never
 * an audit actor. session_epoch is the account's at consent: a raised epoch
 * ends the grant. expires_at is the absolute end; refresh_idle_until moves
 * with each refresh.
 *
 * app_codes: authorization codes, single use, by sha256.
 *
 * app_tokens: access and refresh tokens, by sha256. rotated_at marks a
 * refresh token that was used: a second use revokes the grant.
 */
export const APP_ACCESS_DDL = `
create table if not exists app_grants (
  id text primary key,
  account_id text not null,
  client_id text not null,
  client_name text not null,
  client_host text not null,
  scopes text not null,
  session_epoch integer not null,
  created_at bigint not null,
  last_used_at bigint,
  refresh_idle_until bigint not null,
  expires_at bigint not null,
  revoked_at bigint
);
create index if not exists app_grants_account on app_grants (account_id);
create table if not exists app_codes (
  code_hash text primary key,
  grant_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  resource text not null,
  expires_at bigint not null,
  used_at bigint
);
create index if not exists app_codes_grant on app_codes (grant_id);
create table if not exists app_tokens (
  token_hash text primary key,
  grant_id text not null,
  kind text not null check (kind in ('access', 'refresh')),
  created_at bigint not null,
  expires_at bigint not null,
  rotated_at bigint
);
create index if not exists app_tokens_grant on app_tokens (grant_id);
`;
