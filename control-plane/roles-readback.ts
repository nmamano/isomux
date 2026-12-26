// The read-back of the role posture and the grants from the engine's
// catalog, and the checks that compare it with roles.ts.
import type { RolePosture } from "./roles-audited.ts";
import {
  PROVISIONER_REACHABLE,
  type ReachableVerb,
  WEB_REACHABLE,
} from "./roles-reachable.ts";
import {
  type Bound,
  grantKeys,
  PROVISIONER_BUDGET,
  PROVISIONER_GRANTS,
  runtimeRoles,
  type TableGrant,
  UNALLOCATED_RESERVE,
  USABLE_CEILING,
  WEB_BUDGET,
  WEB_GRANTS,
  WORST_CASE_AGGREGATE,
} from "./roles.ts";

/**
 * May this program touch the owner's role configuration?
 *
 * The owner is not ours the way the two runtime roles are: its configuration
 * can carry provider or operator defaults, and converging it to our pair would
 * erase them silently. So the acceptable starting states are enumerated - it
 * carries nothing, or it already carries exactly what we would set - and
 * anything else REFUSES BEFORE ANY MUTATION rather than being overwritten.
 */
export function ownerConfigIsAcceptable(
  config: readonly string[],
  bounds: readonly Bound[],
): boolean {
  if (config.length === 0) return true;
  return boundsAreExact(config, bounds);
}

/** What the catalog says about one role, as small integers and booleans. */
export interface RoleFacts {
  present: boolean;
  connectionLimit: number;
  boundsExact: boolean;
  canLogin: boolean;
  memberships: number;
  writeGrants: number;
}

/** The one query behind `roleFacts`, kept here so the posture instrument and
 * the tests read the catalog the same way. */
export function roleFactsSql(): string {
  return (
    "select r.rolname as role, r.rolconnlimit as connection_limit, " +
    "r.rolcanlogin as can_login, coalesce(r.rolconfig, '{}') as config, " +
    "(select count(*) from pg_auth_members m where m.member = r.oid) as memberships, " +
    "(select count(*) from information_schema.table_privileges p " +
    " where p.grantee = r.rolname and p.privilege_type in " +
    " ('INSERT', 'UPDATE', 'DELETE')) as write_grants " +
    "from pg_roles r where r.rolname = any($1)"
  );
}

/** Do a role's `rolconfig` entries carry EXACTLY the governed bounds? */
export function boundsAreExact(
  config: readonly string[],
  bounds: readonly Bound[],
): boolean {
  const want = new Set(bounds.map(([name, value]) => `${name}=${value}`));
  const have = new Set(config);
  if (want.size !== have.size) return false;
  for (const entry of want) if (!have.has(entry)) return false;
  return true;
}

/**
 * Read the posture back out of the catalog.
 *
 * The instrument half, and it is deliberately separate from the statements that
 * put the posture there: a program that reports what it just asked for is
 * reporting its own intent. Everything returned is a boolean or a small
 * integer - no role is named back, because a role name is the username half of
 * a connection string.
 *
 * It validates no name: the names go to the catalog as a bind parameter, never
 * into the statement. Every caller has validated the roster against the owner
 * before it mutated anything.
 */
export async function readRolePosture(
  query: (sql: string, args: unknown[]) => Promise<Record<string, unknown>[]>,
  bounds: readonly Bound[],
  ownerRole: string,
  roster: readonly RolePosture[] = runtimeRoles(),
): Promise<Map<string, RoleFacts>> {
  const wanted = [...roster.map((r) => r.role), ownerRole];
  const rows = (await query(roleFactsSql(), [wanted])) as {
    role: string;
    connection_limit: number;
    can_login: boolean;
    config: string[] | null;
    memberships: string;
    write_grants: string;
  }[];
  const out = new Map<string, RoleFacts>();
  for (const role of wanted) {
    const row = rows.find((r) => r.role === role);
    out.set(role, {
      present: row !== undefined,
      connectionLimit: row?.connection_limit ?? 0,
      boundsExact: boundsAreExact(row?.config ?? [], bounds),
      canLogin: row?.can_login === true,
      memberships: Number(row?.memberships ?? -1),
      writeGrants: Number(row?.write_grants ?? -1),
    });
  }
  return out;
}

/**
 * What the catalog ACTUALLY grants each role, table by table and verb by verb.
 *
 * The read-back that matters. Counting write grants tells you a number moved;
 * it does not tell you whether the number is the matrix. This compares the two
 * sets and reports what is missing and what is EXCESS - and excess is the
 * interesting direction, because `GRANT` only adds and a matrix that has been
 * narrowed leaves the wider privilege behind unless something revokes it.
 */
export function matrixSql(): string {
  // A column grant is not in table_privileges. column_privileges lists a table
  // grant once per column too, so only the column rows no table grant covers
  // are added. table_privileges is read ONCE: as a correlated subquery the
  // view ran again for every column row, 1.8 s per call against 80 ms
  // (measured 2026-10-19).
  return (
    "with t as materialized (select grantee, table_name, privilege_type " +
    "from information_schema.table_privileges " +
    "where grantee = any($1) and table_schema = 'public') " +
    "select grantee as role, table_name as table, privilege_type as verb, " +
    "null::text as column from t " +
    "union all " +
    "select c.grantee, c.table_name, c.privilege_type, c.column_name " +
    "from information_schema.column_privileges c " +
    "where c.grantee = any($1) and c.table_schema = 'public' " +
    "and not exists (select 1 from t where t.grantee = c.grantee " +
    " and t.table_name = c.table_name and t.privilege_type = c.privilege_type)"
  );
}

/** One row of `matrixSql`. `column` is null for a table grant. */
export interface MatrixRow {
  role: string;
  table: string;
  verb: string;
  column?: string | null;
}

/** The key `grantKeys` gives the same privilege. */
function rowKey(row: {
  table: string;
  verb: string;
  column?: string | null;
}): string {
  const verb = row.verb.toLowerCase();
  return row.column
    ? `${row.table}(${row.column}):${verb}`
    : `${row.table}:${verb}`;
}

export interface MatrixVerdict {
  missing: number;
  excess: number;
  exact: boolean;
}

/**
 * Is the provisioner's matrix EXACTLY what its call graph reaches?
 *
 * Both directions, at table-and-verb precision, and the names come back so a
 * failure says which entry rather than only how many. "Is everything the code
 * touches granted" is the weaker question, and it is the one that let four
 * unreachable verbs sit in the matrix while the one the seam needed was
 * missing: it can only ever find the narrow half.
 *
 *   missing - the call graph reaches it and the matrix does not carry it. This
 *             is a 42501 on a live path, which is what happened on 2026-08-12.
 *   excess  - the matrix carries it and no committed path of the deployed
 *             command reaches it. Not an outage, and still a boundary that says
 *             something untrue about what the machine can do.
 */
export function provisionerMatrixAgainstReachable(
  grants: readonly TableGrant[] = PROVISIONER_GRANTS,
  reachable: readonly ReachableVerb[] = PROVISIONER_REACHABLE,
): MatrixAgainstReachable {
  return matrixAgainstReachable(grants, reachable);
}

export interface MatrixAgainstReachable {
  missing: string[];
  excess: string[];
  exact: boolean;
}

function matrixAgainstReachable(
  grants: readonly TableGrant[],
  reachable: readonly ReachableVerb[],
): MatrixAgainstReachable {
  const granted = new Set(grants.flatMap(grantKeys));
  const needed = new Set(
    reachable.flatMap((r) =>
      r.columns
        ? r.columns.map((column) => `${r.table}(${column}):${r.verb}`)
        : [`${r.table}:${r.verb}`],
    ),
  );
  const missing = [...needed].filter((e) => !granted.has(e)).sort();
  const excess = [...granted].filter((e) => !needed.has(e)).sort();
  return {
    missing,
    excess,
    exact: missing.length === 0 && excess.length === 0,
  };
}

/**
 * Is the web's matrix EXACTLY what its call graph reaches? The same two
 * directions as `provisionerMatrixAgainstReachable`, against `WEB_REACHABLE`.
 * MISSING here is the 2026-08-24 signup outage.
 */
export function webMatrixAgainstReachable(
  grants: readonly TableGrant[] = WEB_GRANTS,
  reachable: readonly ReachableVerb[] = WEB_REACHABLE,
): MatrixAgainstReachable {
  return matrixAgainstReachable(grants, reachable);
}

export function judgeMatrix(
  rows: readonly MatrixRow[],
  role: string,
  grants: readonly TableGrant[],
): MatrixVerdict {
  const want = new Set(grants.flatMap(grantKeys));
  const have = new Set<string>();
  for (const row of rows) {
    if (row.role !== role) continue;
    have.add(rowKey(row));
  }
  let missing = 0;
  for (const entry of want) if (!have.has(entry)) missing++;
  let excess = 0;
  for (const entry of have) if (!want.has(entry)) excess++;
  return { missing, excess, exact: missing === 0 && excess === 0 };
}

/**
 * EVERY table privilege Postgres can grant, not just the four this build uses.
 *
 * The sweep has to ask about all of them or it is not a boundary check. A
 * PUBLIC `truncate` is a verb the web tier can exercise and the matrix forbids,
 * and a sweep that only asked about the four granted verbs would report `exact`
 * while the role could empty a table. `references` and `trigger` are the same
 * shape, and `maintain` arrived in Postgres 17. Verified accepted by
 * `has_table_privilege` on both engines this build runs against (Postgres 18,
 * measured 2026-08-11); an engine that does not know one of these names makes
 * the sweep throw, which refuses rather than passes.
 *
 * The MATRIX stays the four verbs it grants - so the other four are always
 * excess, which is the point.
 */
export const ALL_VERBS = [
  "select",
  "insert",
  "update",
  "delete",
  "truncate",
  "references",
  "trigger",
  "maintain",
] as const;

/** What a role may effectively do to the SCHEMA, and to any sequence in it. */
export function schemaPrivilegeSql(): string {
  return (
    "select r.role as role, " +
    "has_schema_privilege(r.role, 'public', 'USAGE') as usage, " +
    "has_schema_privilege(r.role, 'public', 'CREATE') as create " +
    "from unnest($1::text[]) as r(role)"
  );
}

/** Sequences are granted to nobody by this build, and the schema has none - so
 * this proves the absence rather than assuming it. */
export function sequencePrivilegeSql(): string {
  return (
    "select count(*)::int as held from unnest($1::text[]) as r(role), " +
    "(select c.oid::regclass::text as name from pg_class c " +
    " join pg_namespace n on n.oid = c.relnamespace " +
    " where n.nspname = 'public' and c.relkind = 'S') as s, " +
    "unnest(array['USAGE', 'SELECT', 'UPDATE']) as v(verb) " +
    "where has_sequence_privilege(r.role, s.name, v.verb)"
  );
}

/**
 * What a role can ACTUALLY do, rather than what was granted to it directly.
 *
 * `information_schema.table_privileges` lists grants whose grantee is the role
 * itself, and a boundary read only through it can be defeated without touching
 * the role at all: a privilege held by PUBLIC is one every role has, and the
 * matrix check would go on reporting `exact` while the web tier could delete
 * rows it may only read. `has_table_privilege` answers the question the
 * boundary is actually about - can this role do this - and it accounts for
 * PUBLIC and for memberships, which is why the sweep is over every table and
 * every verb rather than over the matrix's own entries.
 */
export function effectivePrivilegeSql(): string {
  // has_table_privilege is false for a privilege held on columns only. So each
  // column is asked too, for the verbs Postgres grants per column, wherever the
  // table-level privilege is absent.
  return (
    "select r.role as role, t.name as table, v.verb as verb, " +
    "null::text as column, " +
    "has_table_privilege(r.role, t.name, v.verb) as allowed " +
    "from unnest($1::text[]) as r(role), unnest($2::text[]) as t(name), " +
    "unnest($3::text[]) as v(verb) " +
    "union all " +
    "select r.role, t.name, v.verb, a.attname::text, " +
    "has_column_privilege(r.role, t.name, a.attname::text, v.verb) " +
    "from unnest($1::text[]) as r(role), unnest($2::text[]) as t(name), " +
    "unnest($3::text[]) as v(verb), pg_attribute a " +
    "where a.attrelid = to_regclass(t.name) and a.attnum > 0 " +
    "and not a.attisdropped " +
    "and lower(v.verb) in ('select', 'insert', 'update', 'references') " +
    "and not has_table_privilege(r.role, t.name, v.verb)"
  );
}

export interface EffectiveRow {
  role: string;
  table: string;
  verb: string;
  /** Null for the table-level answer. */
  column?: string | null;
  allowed: boolean;
}

/**
 * Compare what a role CAN do against what the matrix says it may.
 *
 * `excess` is the direction that matters: a verb the role can exercise and the
 * matrix does not carry is the boundary being wrong, whatever the grant tables
 * say about who granted it.
 */
export function judgeEffective(
  rows: readonly EffectiveRow[],
  role: string,
  grants: readonly TableGrant[],
): MatrixVerdict {
  const want = new Set(grants.flatMap(grantKeys));
  let missing = 0;
  let excess = 0;
  for (const row of rows) {
    if (row.role !== role) continue;
    const key = rowKey(row);
    if (row.allowed && !want.has(key)) excess++;
    if (!row.allowed && want.has(key)) missing++;
  }
  return { missing, excess, exact: missing === 0 && excess === 0 };
}

/** What the catalog says about a role that ALREADY EXISTS under one of our
 * names, before this build takes it over. */
export function roleIdentitySql(): string {
  return (
    "select r.rolname as role, r.rolcanlogin as can_login, " +
    "coalesce(r.rolconfig, '{}') as config, " +
    // BOTH DIRECTIONS. Counting only the roles this one belongs to misses the
    // half that hands OUR privileges to somebody else: a role that a STRANGER
    // is a member of gives them everything the matrix is about to grant it.
    // Not every incoming edge is a stranger, though - see the next column.
    "(select count(*)::int from pg_auth_members m where m.member = r.oid) as belongs_to, " +
    "(select count(*)::int from pg_auth_members m where m.roleid = r.oid) as members_of_it, " +
    // THE OWNER'S OWN MEMBERSHIP IS NOT A THIRD PARTY, and on a managed
    // provider it is not optional either. Postgres 16+ grants a NON-SUPERUSER
    // creator ADMIN OPTION in the role it creates, so on Neon - whose owner is
    // not a superuser - every role this build creates has the owner as a
    // member from the moment it exists (measured on the suites branch
    // 2026-08-12: one member each, the owner, with admin option). A local
    // container whose owner IS a superuser records no such row, which is why
    // no rehearsal here could see it.
    //
    // It is what LETS a non-superuser owner manage the role afterwards - ALTER
    // and DROP both need it - and it grants nothing, because the owner already
    // owns every table the matrix names. So it is excluded from the predicate
    // while `members_of_it` stays reported, and any OTHER member still refuses.
    // BY OID, against the AUTHENTICATED role. The name of the owner is never
    // an argument to this query: `current_user` is resolved to an oid by the
    // engine and the comparison is oid against oid, so nothing a caller could
    // pass decides which member is exempt (reviewer ruling, 2026-08-12).
    "(select count(*)::int from pg_auth_members m " +
    " where m.roleid = r.oid and m.member <> " +
    "   (select o.oid from pg_roles o where o.rolname = current_user)) " +
    " as members_other_than_owner, " +
    // CLUSTER-WIDE OWNERSHIP. `pg_class` is one database's relations; these
    // names are global, and a role owning a schema, a database, a function or
    // anything in another database is not an inert residue. `pg_shdepend` is
    // the shared catalog that records owner dependencies across the cluster
    // (readable on this provider, measured 2026-08-11).
    "(select count(*)::int from pg_shdepend d where d.refobjid = r.oid " +
    " and d.deptype = 'o') as owns_anything, " +
    "(select count(*)::int from pg_database d where d.datdba = r.oid) as owns_databases, " +
    "(select count(*)::int from pg_namespace n where n.nspowner = r.oid) as owns_schemas, " +
    "(select count(*)::int from pg_class c where c.relowner = r.oid) as owns_relations, " +
    "(select count(*)::int from pg_proc p where p.proowner = r.oid) as owns_routines, " +
    "(select count(*)::int from pg_type t where t.typowner = r.oid) as owns_types, " +
    "(select count(*)::int from pg_stat_activity a where a.usename = r.rolname) as backends " +
    "from pg_roles r where r.rolname = any($1)"
  );
}

export interface RoleIdentity {
  role: string;
  can_login: boolean;
  config: string[] | null;
  belongs_to: number;
  /** Reported, never the predicate: on a managed provider the owner is always
   * one of these. */
  members_of_it: number;
  /** The count that decides. Anything but the owner is a third party holding
   * what this build is about to grant. */
  members_other_than_owner: number;
  owns_anything: number;
  owns_databases: number;
  owns_schemas: number;
  owns_relations: number;
  owns_routines: number;
  owns_types: number;
  backends: number;
}

/**
 * May this build take over a role that is already there?
 *
 * ONLY IF IT IS OUR OWN INERT RESIDUE. These are GLOBAL names in a production
 * cluster, and `create if absent` followed by `reset all` and a fresh grant set
 * would silently adopt somebody else's role - including one a different system
 * is authenticating as. So a pre-existing role must look like what a previous
 * run of this program leaves behind and nothing else: it cannot log in, belongs
 * to nothing, owns nothing, has NO MEMBER OTHER THAN THE OWNER, and has nobody
 * connected as it. Anything else refuses before the transaction opens.
 *
 * The owner exemption is narrow and one-directional. `belongs_to` - our role
 * being a member of something else - stays zero-tolerance, because that is the
 * direction that hands our privileges outward.
 */
export function residueIsInert(identity: RoleIdentity): boolean {
  const counts = [
    identity.belongs_to,
    // NOT `members_of_it`: see `roleIdentitySql`. The owner's own admin
    // membership is created by Postgres itself when a non-superuser creates a
    // role, and refusing on it would mean this build could never re-run
    // against the provider it deploys on - a check that fails on its own
    // correct state is not a check (measured, and ruled 2026-08-12).
    identity.members_other_than_owner,
    identity.owns_anything,
    identity.owns_databases,
    identity.owns_schemas,
    identity.owns_relations,
    identity.owns_routines,
    identity.owns_types,
    identity.backends,
  ];
  // A count this build could not read is not a zero. Anything unreadable
  // arrives as a negative or a NaN and refuses, rather than passing because the
  // question could not be asked.
  if (counts.some((n) => !Number.isInteger(n) || n !== 0)) return false;
  return identity.can_login === false;
}

/**
 * How many runtime roles are EXACTLY governed, from catalog facts.
 *
 * The predicate behind the bootstrap report's evidence line. "Has some limit
 * and some configuration" would count a role carrying the wrong cap and a stale
 * setting, which is precisely the state a report is supposed to distinguish.
 */
export function governedRoleCount(
  posture: ReadonlyMap<string, RoleFacts>,
  roster: readonly RolePosture[] = runtimeRoles(),
): number {
  let exact = 0;
  for (const { role, budget } of roster) {
    const facts = posture.get(role);
    if (
      facts?.present === true &&
      facts.connectionLimit === budget &&
      facts.boundsExact
    ) {
      exact++;
    }
  }
  return exact;
}

/**
 * The verdict a gate exits on.
 *
 * Separated from the command that collects the claims so it can be tested
 * directly: the failure this guards against is a program that PRINTS a false
 * predicate and exits zero, which is a gate that has become a formality. Any
 * false claim is a failure, and the names come back so the transcript says
 * which.
 */
export function failedClaims(
  claims: readonly (readonly [string, boolean])[],
): string[] {
  return claims.filter(([, ok]) => !ok).map(([name]) => name);
}

/** The inequality, as one line a transcript can carry. */
export function postureLine(): string {
  return (
    `deployed_worst_case ${WEB_BUDGET}+${PROVISIONER_BUDGET}=` +
    `${WORST_CASE_AGGREGATE} usable ${USABLE_CEILING} reserve ${UNALLOCATED_RESERVE} ` +
    `owner_uncapped_break_glass true`
  );
}
