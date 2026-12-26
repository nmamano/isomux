// The tables of Hosted Isomux's mail relay (task 3be8a01f part 6), kept out of
// store-schema.ts for its size. store-schema.ts splices MAIL_RELAY_DDL into
// SCHEMA, and bootstrap.ts migrateMailRelayTables runs it on an existing
// database.

/** The tables MAIL_RELAY_DDL creates, for store-schema.ts PRODUCT_TABLES. */
export const MAIL_RELAY_TABLES = [
  "mail_relay_keys",
  "mail_relay_days",
] as const;

/**
 * mail_relay_keys: one office's relay keys. Only the sha256 of a key is
 * stored; at most one row per instance is active (making a key revokes the
 * one before it in the same transaction).
 *
 * mail_relay_days: the mails the relay sent for an office on one UTC day
 * (day = days since the epoch), for the daily cap. Old rows stay: nothing in
 * this build deletes, and a row holds no personal data.
 */
export const MAIL_RELAY_DDL = `
create table if not exists mail_relay_keys (
  id text primary key,
  instance_id text not null,
  key_hash text not null unique,
  status text not null check (status in ('active', 'revoked')),
  created_at bigint not null,
  revoked_at bigint
);
create unique index if not exists mail_relay_keys_one_active
  on mail_relay_keys (instance_id) where status = 'active';
create table if not exists mail_relay_days (
  instance_id text not null,
  day integer not null,
  count integer not null check (count >= 0),
  primary key (instance_id, day)
);
`;
