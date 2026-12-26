// How the control plane connects to its database: the pool limits, the
// settings that a session must carry, and errors without connection details.
import pg from "pg";
import type { PoolConfig } from "pg";

/**
 * How long a statement, a connect and an abandoned transaction may take.
 *
 * Measured on this schema, an ordinary statement is under a millisecond, so
 * thirty seconds is not a budget for slow SQL - it is the bound on a wedged row
 * lock, which is the only way a statement here can take real time. The
 * idle-in-transaction bound is the matching one for a holder that died with
 * `begin` open: without it, its locks outlive it until someone notices.
 *
 * The connect bound is shorter and points at a person: a control plane whose
 * database is unreachable must say so in seconds rather than hang.
 */
const STATEMENT_TIMEOUT_MS = 30_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;
export const CONNECT_TIMEOUT_MS = 5_000;

/**
 * What one process may hold open against the database.
 *
 * Optional, and absent everywhere but the web app: a CLI is one short-lived
 * command and the tick loop is one process on a box we operate, so `pg`'s own
 * defaults are the right answer for both. The web app is the caller that has to
 * say a number out loud, because its process count is the platform's decision
 * rather than ours - see the comment over its constants.
 */
export interface PoolLimits {
  /** Connections this process may hold at once. */
  max: number;
  /** How long an unused connection is kept before it is dropped, ms. */
  idleTimeoutMillis: number;
}

/** Postgres OID 20, int8. */
const INT8_OID = 20;

/**
 * Times are ms epochs in `bigint` columns, and `pg` hands bigint back as a
 * STRING by default - which would turn every timestamp into a string the
 * moment it crossed the driver, silently, since a string compares and
 * serialises without complaining.
 *
 * The parser is attached to OUR POOL rather than installed with
 * `pg.types.setTypeParser`, which is process-global: a second pg user in the
 * same process (a Next app, a script) must not have its int8 reads changed by
 * a Store opening. Null stays null; a ms epoch is far below 2^53, so Number
 * is exact.
 */
export const TYPES: PoolConfig["types"] = {
  getTypeParser: (oid: number, format?: "text" | "binary") =>
    oid === INT8_OID
      ? (value: string | null) => (value === null ? null : Number(value))
      : (pg.types.getTypeParser(oid, format) as (value: string) => unknown),
};

/** Postgres SQLSTATE 23505, unique_violation. */
const UNIQUE_VIOLATION = "23505";

/**
 * Did this error come from a uniqueness rule the database enforces?
 *
 * ONE COPY, exported, because the callers that ask are the ones where a wrong
 * answer is silent: a name reservation that reads a real failure as "taken"
 * refuses a customer their own name, and one that reads a CHECK violation as a
 * duplicate turns a bug into a shrug. Postgres separates them - 23505 is
 * uniqueness, 23514 is a check - so nothing here matches on message text.
 *
 * It covers both the primary key and a unique index, which Postgres reports
 * identically and distinguishes by `constraint`.
 */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: unknown })?.code === UNIQUE_VIOLATION;
}

/**
 * What to call this database in a sentence.
 *
 * A FIXED STRING, naming the configuration SOURCE rather than anything derived
 * from the configured value. The value used to be a file path, which could be
 * printed; it is now a credential, and a credential has no safe abbreviation.
 * Stripping the password is not enough - measured 2026-08-11, the host carries
 * a Neon endpoint id, the role travels in the driver's own 28P01 message, and
 * every one of those is a fragment of a DSN. An operator who has to act needs
 * to know WHERE the value is configured, and that is a constant.
 */
export const DATABASE_NAME = "the database named by CONTROL_PLANE_DB";

/**
 * The two bounds this build states as guarantees, as `options` tokens.
 *
 * They used to travel as pg pool options, which the driver sends as protocol
 * startup fields. Measured 2026-08-11: the local Postgres applies those and
 * NEON SILENTLY IGNORES THEM - `current_setting('statement_timeout')` came back
 * `30s` locally and `0` on Neon's direct endpoint, with no error and no
 * warning. A bound that is quietly absent in the only deployment target is not
 * a bound, and the README argues these two cap a wedged row lock and a holder
 * that died with `begin` open.
 *
 * The same values DO apply when they travel in the `options` startup parameter,
 * which is the channel the test DSNs already use for `search_path` (measured
 * the same day, both engines). So the store BUILDS the connection string it
 * uses rather than trusting whoever wrote the DSN, and `assertBoundsInEffect`
 * reads them back: a provider that swallows `options` too is caught at open
 * instead of during an incident.
 */
export const GOVERNED_SETTINGS: [string, string][] = [
  // Seconds, because that is the unit `current_setting` answers in: the
  // read-back compares the engine's own rendering, so asking in milliseconds
  // would fail a comparison against a value that is actually correct.
  ["statement_timeout", `${STATEMENT_TIMEOUT_MS / 1000}s`],
  [
    "idle_in_transaction_session_timeout",
    `${IDLE_IN_TRANSACTION_TIMEOUT_MS / 1000}s`,
  ],
];

/**
 * Merge our two bounds into a DSN's `options`, AUTHORITATIVELY.
 *
 * Every token that sets either governed name is dropped first - in both the
 * `-c name=value` and the `--name=value` form, and however many copies there
 * are - and ours are appended last. Unrelated tokens (`-c search_path=...`, the
 * one the test harness depends on) are preserved in order. A caller who writes
 * a different statement_timeout into CONTROL_PLANE_DB does not get it: this is
 * the store's own guarantee, not a default it offers.
 */
export function withGovernedOptions(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not a URL we can reason about. Handing it back unchanged lets the driver
    // produce the error, which is a better one than anything invented here.
    return url;
  }
  const governed = new Set(GOVERNED_SETTINGS.map(([name]) => name));
  const kept: string[] = [];
  const existing = parsed.searchParams.get("options") ?? "";
  const tokens = existing.split(/\s+/).filter((t) => t.length > 0);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // `-c name=value` arrives either as one token or as two.
    if (token === "-c") {
      const next = tokens[i + 1] ?? "";
      i++;
      if (!governed.has(next.split("=")[0])) kept.push("-c", next);
      continue;
    }
    const named = token.startsWith("--")
      ? token.slice(2)
      : token.startsWith("-c")
        ? token.slice(2)
        : null;
    if (named !== null && governed.has(named.split("=")[0])) continue;
    kept.push(token);
  }
  for (const [name, value] of GOVERNED_SETTINGS)
    kept.push("-c", `${name}=${value}`);
  parsed.searchParams.set("options", kept.join(" "));
  return parsed.toString();
}

/**
 * Every fragment of a DSN, so an error can be scrubbed of all of them.
 *
 * Password, role, host (which carries the endpoint id), PORT, database name,
 * every query parameter NAME and VALUE - `options` included, and each token
 * inside a value - and the whole string. NO LENGTH EXEMPTION: an earlier
 * version skipped anything under four characters, which is precisely how a
 * short role, a two-letter database or a port escapes.
 */
function componentsOf(url: string): string[] {
  const out = new Set<string>([url]);
  const add = (value: string | null | undefined): void => {
    if (!value) return;
    out.add(value);
    try {
      out.add(decodeURIComponent(value));
    } catch {
      // A value that is not valid percent-encoding is already covered raw.
    }
    out.add(encodeURIComponent(value));
  };
  try {
    const parsed = new URL(url);
    add(parsed.password);
    add(parsed.username);
    add(parsed.hostname);
    add(parsed.host);
    add(parsed.port);
    // Each label of the host on its own: the leftmost one is the provider's
    // endpoint id and identifies the compute by itself, so a message quoting
    // only that is a leak even though it quotes no whole component.
    //
    // A PURELY NUMERIC label is not a component, and this is the one exclusion
    // in this function. It is not a length rule dressed up: an IPv4 octet
    // identifies nothing on its own, and admitting `0` and `1` from
    // `127.0.0.1` makes EVERY string fail the check - including the SQLSTATE,
    // which is how this was found. A boundary that emits nothing at all is not
    // safer, it is only blinder, and the whole host and the whole DSN remain
    // components either way.
    for (const label of parsed.hostname.split(".")) {
      if (!/^[0-9]+$/.test(label)) add(label);
    }
    add(parsed.pathname.replace(/^\//, ""));
    for (const [name, value] of parsed.searchParams) {
      add(name);
      add(value);
      // A value is itself a list of tokens, and a check against the whole
      // value alone misses a message quoting only the schema out of it.
      for (const token of value.split(/[\s=]+/)) add(token);
    }
  } catch {
    // An unparseable string is still covered whole.
  }
  out.delete("");
  return [...out];
}

/** Does this text contain ANY component of the connection string? */
function leaks(text: string, components: string[]): boolean {
  return components.some((component) => text.includes(component));
}

/**
 * An error carrying nothing derived from the connection string.
 *
 * The NAME tells a reader why the text is thin, where a bare `Error` would look
 * like the driver said something strange.
 */
export class RedactedDatabaseError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = "RedactedDatabaseError";
  }
}

/**
 * The code a RedactedDatabaseError carries when the pool gave up waiting for a
 * connection: a new connection that did not finish its handshake, or a checkout
 * that waited in the queue. Both are the driver's own errors and carry no code.
 */
export const CONNECT_TIMEOUT_CODE = "connect-timeout";

/** The driver's fixed messages for those two timeouts (pg-pool 3). */
const CONNECT_TIMEOUT_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
]);

/**
 * A statement or a transaction asked for a connection after `close()` began.
 *
 * Its own class rather than a RedactedDatabaseError: the database was never
 * asked, so nothing about it is known. In a test, this is a body that kept
 * running after its timeout, past the teardown that closed its store.
 */
export class StoreClosedError extends Error {
  constructor() {
    super("the store was closed before this statement ran");
    this.name = "StoreClosedError";
  }
}

/** The structured fields a Postgres error carries that are OURS by
 * construction - a table, a column, a constraint are literals in
 * store-schema.ts and the *-ddl.ts files. `schema` is deliberately absent: it
 * can be the search_path out of `options`, which is a DSN component. `detail`,
 * `hint` and `where` are absent because they interpolate values. */
const SAFE_FIELDS = [
  "severity",
  "table",
  "column",
  "constraint",
  "routine",
] as const;

/**
 * Sanitize a driver failure BEFORE it can reach anything that prints.
 *
 * THE DRIVER'S FREE-TEXT MESSAGE IS NEVER PASSED THROUGH. Not scrubbed, not
 * checked and forwarded - never copied at all. Two earlier designs tried to
 * keep it and both were wrong: replacing each component substring mangles a
 * diagnostic into holes and cannot handle a one-character role, and skipping
 * short components to avoid that lets a short role, a two-letter database or a
 * port straight out. Forwarding a message that merely LOOKS clean is the same
 * bet with an extra step, and it rests on the component list being exhaustive -
 * which is the assumption that failed when a message quoting only the endpoint
 * id passed a whole-hostname check.
 *
 * What IS emitted: a fixed sentence chosen by error class, plus the structured
 * fields in SAFE_FIELDS, which are literals of ours rather than provider text.
 * Those still go through the component check, as a second line rather than the
 * first. The stack is rebuilt from `at ...` frames with a sanitized header,
 * because a stack's first line is the driver's message and copying one whole
 * would smuggle the free text past everything above.
 *
 * The consequence is worth stating rather than hiding: an ordinary SQL failure
 * now reads `the database refused a statement (SQLSTATE 23505)
 * constraint=operations_pkey table=operations` instead of the engine's prose.
 * That is a real debugging cost, deliberately paid - the alternative is a
 * boundary whose safety depends on a list of substrings staying complete.
 *
 * Two measurements make a class allowlist impossible too (2026-08-11): a bad
 * password answers SQLSTATE 28P01 with `password authentication failed for user
 * '<role>'`, so a legitimate SQLSTATE carries the role, and a refused port
 * answers ECONNREFUSED with the address.
 *
 * NO CAUSE IS ATTACHED. A cause is exactly how the original message comes back,
 * through any logger that walks the chain.
 */
export function redactConnectionDetails(err: unknown, url: string): Error {
  const components = componentsOf(url);
  const safe = (text: unknown): string | null =>
    typeof text === "string" && text.length > 0 && !leaks(text, components)
      ? text
      : null;

  const rawCode = (err as { code?: string } | null)?.code;
  // The pool's two timeouts carry no code, and without one they would read as
  // any other unreachable database. Their messages are the driver's own fixed
  // text, so matching them reads no connection detail.
  const timedOut =
    rawCode === undefined &&
    err instanceof Error &&
    CONNECT_TIMEOUT_MESSAGES.has(err.message);
  const code = timedOut ? CONNECT_TIMEOUT_CODE : (safe(rawCode) ?? undefined);
  // A SQLSTATE is five characters of the engine's own vocabulary; anything else
  // (ECONNREFUSED, ENOTFOUND, a TLS code, nothing at all) came from the socket.
  const isStatement = code !== undefined && /^[0-9A-Z]{5}$/.test(code);
  const parts = [
    isStatement
      ? `the database refused a statement (SQLSTATE ${code})`
      : timedOut
        ? // A checkout can time out while every connection is busy, with the
          // database itself fine.
          `no connection to ${DATABASE_NAME} was ready in time (${code})`
        : `${DATABASE_NAME} could not be reached` +
          (code === undefined ? "" : ` (${code})`),
  ];
  for (const field of SAFE_FIELDS) {
    const value = safe((err as Record<string, unknown> | null)?.[field]);
    if (value) parts.push(`${field}=${value}`);
  }
  const message = parts.join(" ");

  const sanitized = new RedactedDatabaseError(message, code);

  // THE STACK IS REBUILT FROM FRAMES, never copied whole. A stack's FIRST LINE
  // is `Error: <the driver's own message>`, so retaining a stack that merely
  // passed a component check would have carried the driver's free text across
  // this boundary through the back door - and made safety depend on
  // `componentsOf` being exhaustive after all. The header is discarded
  // unconditionally and replaced with the sanitized one; only `at ...` frames
  // are considered, and they are kept only if EVERY one of them is clean, so a
  // single suspect frame drops the lot rather than being filtered out quietly.
  const frames =
    err instanceof Error && typeof err.stack === "string"
      ? err.stack.split("\n").filter((line) => /^\s*at\s/.test(line))
      : [];
  const header = `${sanitized.name}: ${message}`;
  sanitized.stack =
    frames.length > 0 && frames.every((frame) => safe(frame) !== null)
      ? [header, ...frames].join("\n")
      : header;
  return sanitized;
}
