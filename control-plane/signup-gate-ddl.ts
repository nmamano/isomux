// The sign-up stop (signup-gate.ts, task 272f3cd3). Kept out of
// store-schema.ts for its size. store-schema.ts splices SIGNUP_GATE_DDL into
// SCHEMA, and bootstrap.ts migrateSignupGateTable runs it on an existing
// database.

/** The table SIGNUP_GATE_DDL creates, for store-schema.ts PRODUCT_TABLES. */
export const SIGNUP_GATE_TABLES = ["signup_gate"] as const;

/**
 * One row, seeded here, that says whether new offices can sign up. No runtime
 * role can insert or delete it, so the automatic stop, which shares a
 * transaction with the outcome of a paid order, always finds it.
 */
export const SIGNUP_GATE_DDL = `
create table if not exists signup_gate (
  id text primary key check (id = 'current'),
  state text not null check (state in ('open', 'stopped')),
  changed_at bigint,
  changed_by text,
  reason text
);
insert into signup_gate (id, state) values ('current', 'open')
  on conflict (id) do nothing;
`;
