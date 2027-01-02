// The app registry - the leaf module behind /api/apps. Names, ports, per-app
// data directories, and the JSON file that holds them. See
// internal-docs/agent-apps-design.md.
//
// Nothing here starts a process. Registration allocates a port, reserves a name
// and issues a hostname label; running the app is the supervisor's job, and the
// registry deliberately persists no runtime state (see AppState in
// shared/types.ts).
//
// THE INVARIANT IS WHOLE-LIFE, NOT FOREVER. A name and a port are bound to one
// app for as long as that app exists, and there is no verb that rewrites either
// - both outlive isomux's reach the moment somebody bookmarks the address, so
// moving a live app's address is the failure this registry exists to prevent.
// Deleting an app frees both for reuse. What is
// NEVER freed is the app's hostname lineage: the ledger in apps.json records
// every label ever issued. A reused name returns to the lineage's most recently
// issued address. A separate registration generation prevents server-held app
// credentials and routes from crossing that reuse boundary. Browser-controlled
// origin state can survive; that is the accepted tradeoff for keeping a wanted
// URL (design doc section 4).
// Two consequences that read as over-caution until you connect them to the
// invariant:
//
//   1. CORRUPTION FAILS LOUD, NEVER EMPTY. Every public operation - reads
//      included - starts from a validated snapshot, so a malformed apps.json
//      raises `registry_corrupt` and nothing proceeds. The tempting
//      alternative - the load-time catch-and-return-[] used for cronjobs and
//      tasks - is actively unsafe here: an empty worldview would duplicate a
//      live registration, hand a second app a port that is already serving, and
//      then persist the truncated view over the file that still held the truth.
//      Cronjobs can afford it (a lost row is a job that stops firing); this
//      cannot. Validation is per-record AND cross-record (unique names, unique
//      ports), because a set of individually well-formed records can still be
//      an impossible one.
//   2. PERSISTENCE FAILURES PROPAGATE. saveCronjobs-style catch-and-log would
//      report a registration that was never written, or a delete that did not
//      happen. Every write here throws `persist_failed` and the caller answers
//      500 rather than pretending.
//
// Write ORDER carries the same reasoning. Registration creates the data
// directory and then writes the record: a crash between them leaves an orphan
// directory, which is recoverable. Deletion is one write, and the caller
// sequences the rest: the route tears the unit down and revokes the token
// BEFORE calling remove(), so a name is only freed once the app is provably
// down (see routes/handlers/apps.ts).
//
// A NOTE FOR OLD OFFICES: deletes used to write tombstones to app-history.json,
// which no longer exists as a concept. A leftover file is IGNORED - never read,
// never written, never deleted. Reading it would resurrect the retirement it
// records; deleting it would put a write on a read path (and fail on a
// read-only state dir) to clean up a file that costs nothing.
//
// CONCURRENCY: every operation is fully synchronous, including the bind probe
// (Bun.listen throws synchronously on EADDRINUSE). A register() therefore runs
// read -> allocate -> write without yielding, so two concurrent POSTs cannot
// interleave and hand out the same port. Should any operation here ever become
// async, it needs a mutex - that is the assumption this note exists to flag.
//
// Pure helpers plus an INJECTABLE store (createAppRegistry) so unit tests can
// point at a temp dir and script the port probe, while production uses the
// default singleton over STATE_ROOT/apps - the shape memory-store.ts uses.

import { existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import { isAbsolute, join, resolve } from "path";
import { STATE_ROOT } from "./config.ts";
import { assertMemberOpen } from "./member-removal.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import type { AppRecord } from "../shared/types.ts";
import type { AppErrorCode } from "../shared/contract-shapes.ts";

// The allocation window. Chosen to dodge three separate hazards rather than for
// aesthetics:
//   - ABOVE 10080, the highest entry in the WHATWG fetch spec's "bad port" list
//     (which browsers refuse to connect to outright). The whole list is out of
//     range by construction, so there is no filter to forget.
//   - BELOW 32768, where Linux's ephemeral port range starts. An app allocated
//     inside it would lose its port to an outbound connection at random.
//   - Clear of the defaults agents and tooling actually reach for: 3000, 5173,
//     8000, 8080, 9000, and isomux's own 4000.
export const APP_PORT_MIN = 21000;
export const APP_PORT_MAX = 21999;

// Sanity ceiling, not a product limit: there is no app cap beyond a sanity
// check). A plain constant - nothing about it differs per deployment.
export const MAX_REGISTERED_APPS = 100;

// One DNS label. The name becomes a hostname later, so the limit is RFC 1035's,
// not a taste call. This is the ceiling for a stored record or generated legacy
// label.
export const MAX_APP_NAME_LENGTH = 63;

export const MAX_APP_COMMAND_LENGTH = 4096;
const MAX_APP_DESCRIPTION_LENGTH = 200;

// A hostname label: lowercase alphanumerics and inner hyphens only.
const APP_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// Names an app may not take, because something else already answers to them or
// will. Cheap to extend now and impossible later - every addition is a name
// somebody might already be using.
export const RESERVED_APP_NAMES: ReadonlySet<string> = new Set([
  "www",
  "api",
  "apps",
  "office",
  "isomux",
  "admin",
  "mail",
  "smtp",
  "ns1",
  "ns2",
  "localhost",
  "auth",
  "login",
  "static",
  "assets",
  "files",
  "health",
  "status",
  "ws",
  "docs",
  "cdn",
  // Office routes and extensionless static entries. The coverage test in
  // app-short-url.test.ts checks these against routing sources and ui/dist.
  "tasks",
  "asks",
  "automations",
  "cronjobs",
  "skills",
  "settings",
  "integrations",
  "pager",
  "inbox",
  "chats",
  "overview",
  "users",
  "agents",
  "setup",
  "i",
  "hooks",
  "browser-extension",
  "computer-companion",
  "backup",
  "readyz",
  "icons",
  "katex",
  "mcp",
  "phone-news",
]);

// Every refusal and every failure the registry can raise, carrying the wire
// `error.code` the caller will see. The handler maps code -> HTTP status; the
// registry decides nothing about transport.
export class AppRegistryError extends Error {
  constructor(
    public readonly code: AppErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AppRegistryError";
  }
}

// The recovery advice matters as much as the diagnosis. "Move it aside" is the
// reflex for a corrupt state file and it is exactly wrong here: a MISSING file
// reads as a fresh registry, so moving apps.json aside would hand out names and
// ports that live apps are still serving on. The error must not recommend the
// one action that destroys the invariant it is explaining.
const corrupt = (file: string, why: string): AppRegistryError =>
  new AppRegistryError(
    "registry_corrupt",
    `${file} is unreadable (${why}). The app registry refuses to operate on a ` +
      `partial view of itself: a name or port it cannot see is one it could ` +
      `hand out twice. Restore or repair the file from a known-good copy, then ` +
      `retry. Do not delete it or move it aside - missing state is treated as a ` +
      `fresh registry.`,
  );

// Validate a proposed app name against the grammar and the reserved list.
// Returns the error to raise, or null when the name is acceptable. REJECTS
// rather than sanitizes: an agent chose this string and is about to put it in a
// URL it hands its member, so silently registering `my_app` as `my-app` produces
// a working app at an address nobody was told about.
export function checkAppName(name: string): AppRegistryError | null {
  if (name.length === 0) {
    return new AppRegistryError("invalid_name", "name is required");
  }
  if (name.length > MAX_APP_NAME_LENGTH) {
    return new AppRegistryError(
      "invalid_name",
      `name must be at most ${MAX_APP_NAME_LENGTH} characters because it becomes a hostname label`,
    );
  }
  if (!APP_NAME_PATTERN.test(name)) {
    return new AppRegistryError(
      "invalid_name",
      "name must be lowercase letters, digits and inner hyphens only, " +
        "starting and ending with a letter or digit (it becomes a hostname)",
    );
  }
  if (RESERVED_APP_NAMES.has(name)) {
    return new AppRegistryError(
      "reserved_name",
      `"${name}" is reserved by Isomux and cannot be used as an app name`,
    );
  }
  return null;
}

// The three mutable fields, checked identically by register and update - shared
// rather than duplicated because a rule that held at registration and not at
// update is a rule that can be walked around: PATCH would become the way to put
// a blank command or a relative cwd into a record that could never have been
// registered with one.

function assertCommand(command: string): void {
  // The command is stored VERBATIM (locked in the pickup). Trimming is used only
  // to decide whether it is blank; the length limit applies to what was actually
  // submitted, and what is persisted is the caller's exact string - whitespace
  // can be load-bearing inside a shell command.
  if (command.trim().length === 0) {
    throw new AppRegistryError("invalid_command", "command is required");
  }
  if (command.length > MAX_APP_COMMAND_LENGTH) {
    throw new AppRegistryError(
      "invalid_command",
      `command must be at most ${MAX_APP_COMMAND_LENGTH} characters`,
    );
  }
}

function assertCwd(cwd: string): void {
  if (!isAbsolute(cwd)) {
    throw new AppRegistryError("invalid_cwd", "cwd must be an absolute path");
  }
}

function assertDescription(description: string): void {
  if (description.length > MAX_APP_DESCRIPTION_LENGTH) {
    throw new AppRegistryError(
      "invalid_description",
      `description must be at most ${MAX_APP_DESCRIPTION_LENGTH} characters`,
    );
  }
}

// Whether a port can actually be bound right now. Skips the two "somebody else
// has it" outcomes and PROPAGATES anything else, so a programmer or system
// error surfaces instead of quietly reading as "port busy" a thousand times
// over and reporting the range exhausted.
export function bindProbe(port: number): boolean {
  try {
    const server = Bun.listen({
      hostname: "0.0.0.0",
      port,
      socket: { data() {} },
    });
    server.stop(true);
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "EADDRINUSE" || code === "EACCES") return false;
    throw err;
  }
}

// Lowest free port in the window: not held by a live app, and actually
// bindable. A deleted app's port goes straight back in the pool, so the gap it
// left is the next one handed out.
//
// TOCTOU: the probe closes its socket immediately and the app binds the port
// much later (when a supervisor starts it), so something else can take the port
// in between. The probe narrows that window, it does not close it - it exists
// to skip ports already occupied by processes isomux never registered. The real
// backstop is the app failing to start, which is visible.
function allocatePort(
  used: ReadonlySet<number>,
  probe: (port: number) => boolean = bindProbe,
  min: number = APP_PORT_MIN,
  max: number = APP_PORT_MAX,
): number {
  for (let port = min; port <= max; port++) {
    if (used.has(port)) continue;
    if (!probe(port)) continue;
    return port;
  }
  throw new AppRegistryError(
    "no_port_available",
    `no free port in ${min}-${max}`,
  );
}

// One issued hostname label, kept forever. `label` is the origin; `name` and
// `gen` say which app generation it was minted for, and are what makes the
// reverse collision rule below expressible - a bare list of strings cannot tell
// `foo` generation 2 apart from an app literally named `foo-g2`.
export interface IssuedLabel {
  label: string;
  name: string;
  gen: number;
  issuedAt: number;
  // Rollback stamp for the older admission gate. New registrations set it so
  // rolling back cannot cap or refuse a live hosted label. Older rows can omit
  // it and still load.
  //
  // Server-side only, deliberately: it never reaches AppRecord or the wire.
  // Nothing outside rollback compatibility has a use for it, and putting it on
  // the API would invite one.
  certAdmittedAt?: number;
  registrationGen?: number;
}

// The label an app of this name and generation gets. Generation 1 is the bare
// name, so a first registration reads as the address the human asked for and
// only recycled names carry a suffix.
function labelFor(name: string, gen: number): string {
  return gen === 1 ? name : `${name}-g${gen}`;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Read + parse a state file. A MISSING file is legitimately empty (a fresh
// office); anything present but unparseable is corrupt. An empty or truncated
// file is deliberately NOT special-cased as missing - JSON.parse rejects it and
// that is the correct answer, since a truncated write is exactly the case where
// treating the file as empty would hand a live app's name and port to a second
// one.
// Returns `undefined` for a missing file (never a valid JSON value, so it is an
// unambiguous "absent" signal).
function readStateFile(file: string): unknown {
  if (!existsSync(file)) return undefined;
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch (err) {
    throw corrupt(file, `cannot be read: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw corrupt(file, "not valid JSON");
  }
}

// What actually goes in apps.json. `dataDir` is NOT persisted: it is a pure
// function of the registry directory and the app's name, which never changes
// while the app exists, so storing it would be denormalization whose only
// possible contribution is disagreeing with the truth. It is derived on load instead, which means a hand-edited
// `"dataDir": "/etc"` cannot exist - there is no such field to edit - and the
// path survives the state root moving (a restore, an ISOMUX_HOME override)
// instead of turning every record into corruption.
type PersistedApp = Omit<AppRecord, "dataDir"> & { registrationGen?: number };

const registrationGenerations = new WeakMap<object, number>();

function withRegistrationGeneration<T extends object>(
  app: T,
  generation: number,
): T {
  registrationGenerations.set(app, generation);
  return app;
}

/**
 * Server-held incarnation identity. It is intentionally absent from AppWire.
 * Only records the registry returned carry it. A copy (a spread, an AppWire)
 * throws instead of falling back to hostGen: after a name is reused, hostGen is
 * the deleted app's identity, and its sessions and credentials would match.
 */
export function appRegistrationGeneration(app: AppRecord): number {
  const generation = registrationGenerations.get(app);
  if (generation === undefined) {
    throw new Error(
      `app "${app.name}" has no registration generation: the record did not come from the app registry`,
    );
  }
  return generation;
}

export function _testSetAppRegistrationGeneration(
  app: AppRecord,
  generation: number,
): void {
  registrationGenerations.set(app, generation);
}

// What apps.json holds: the live records AND the ledger of every label ever
// issued, in ONE file. Two files would be the tidier shape and the wrong one -
// a crash between the two writes could leave a live app whose label the ledger
// does not know about, and the next registration would hand that origin out
// again. One file is one atomic write, so the records and the ledger can never
// disagree.
//
// ORDER IS LOAD-BEARING. issuedLabels is in issuance order, and the last row
// for a name is that lineage's address (register reads it with at(-1),
// assertConsistent with reverse().find). register appends a row only for a new
// lineage and otherwise patches registrationGen on the last row in place;
// update and remove never touch the ledger. Never sort, dedupe or rebuild it:
// a sort by label puts `foo-g10` before `foo-g2`.
interface AppsFile {
  apps: PersistedApp[];
  issuedLabels: IssuedLabel[];
}

// The shape every released version wrote: a bare array of records, no labels,
// no ledger. Still read (see loadState), never written again.
type LegacyPersistedApp = Omit<PersistedApp, "hostLabel" | "hostGen">;

// Records plus ledger, as every operation sees them.
interface RegistryState {
  apps: AppRecord[];
  issuedLabels: IssuedLabel[];
}

const isOptionalString = (v: unknown, max: number): boolean =>
  v === undefined || (typeof v === "string" && v.length <= max);
const isNullableString = (v: unknown): boolean =>
  v === null || typeof v === "string";
const isFiniteNumber = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v);

// Full validation of one persisted record. Everything the registry or S2 will
// treat as authoritative is checked; UNKNOWN fields are ignored, so a record
// written by a later version still loads.
//
// The registry's active port window is enforced here deliberately, and it has a
// consequence worth stating: moving the production APP_PORT_MIN/MAX later is a
// BREAKING change that needs a migration, because existing records would fall
// outside it. Tests inject a process-exclusive window, and must validate their
// own persisted records against that same window. The alternative is a
// hand-edited or damaged record pointing an app at port 22, which S2 would
// faithfully turn into a unit.
function isLegacyPersistedApp(
  value: unknown,
  portMin: number,
  portMax: number,
): value is LegacyPersistedApp {
  if (!isPlainObject(value)) return false;
  const {
    name,
    port,
    command,
    cwd,
    memoryMb,
    cpus,
    description,
    userId,
    username,
    createdBy,
    createdByAgentId,
    messageTargetAgentId,
    createdAt,
    thumbnailUpdatedAt,
    archived,
    shouldRun,
    ranBeforeMove,
  } = value;
  return (
    // The name is the key AND a path component, so it is re-checked against the
    // grammar: a hand-edited `../x` must never reach a path join.
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= MAX_APP_NAME_LENGTH &&
    APP_NAME_PATTERN.test(name) &&
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= portMin &&
    port <= portMax &&
    typeof command === "string" &&
    command.trim().length > 0 &&
    command.length <= MAX_APP_COMMAND_LENGTH &&
    // Stored resolved at registration; a relative cwd on disk would resolve
    // against whatever directory the server happens to run from.
    typeof cwd === "string" &&
    isAbsolute(cwd) &&
    // Only the shape: a server that got smaller must still load its apps.
    (memoryMb === undefined ||
      (Number.isSafeInteger(memoryMb) && (memoryMb as number) > 0)) &&
    (cpus === undefined || (isFiniteNumber(cpus) && (cpus as number) > 0)) &&
    isOptionalString(description, MAX_APP_DESCRIPTION_LENGTH) &&
    // Ownership and attribution: absent is not the same as null, so these are
    // required keys even when their value is null.
    isNullableString(userId) &&
    isNullableString(username) &&
    typeof createdBy === "string" &&
    isOptionalString(createdByAgentId, 200) &&
    isOptionalString(messageTargetAgentId, 200) &&
    isFiniteNumber(createdAt) &&
    (thumbnailUpdatedAt === undefined ||
      (Number.isSafeInteger(thumbnailUpdatedAt) &&
        (thumbnailUpdatedAt as number) >= 0)) &&
    (archived === undefined || typeof archived === "boolean") &&
    (shouldRun === undefined || typeof shouldRun === "boolean") &&
    (ranBeforeMove === undefined || typeof ranBeforeMove === "boolean")
  );
}

// A generation counter: a whole number of registrations, so 0, 1.5 and 2^53 are
// all impossible answers rather than merely unlikely ones.
const isGeneration = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1;

// A record from an envelope, where the host fields are REQUIRED. Absence is a
// legacy-array-only condition; inside an envelope it means the file was written
// by something that did not understand labels, and guessing on its behalf is
// how a live app quietly changes origin.
function isPersistedApp(
  value: unknown,
  portMin: number,
  portMax: number,
): value is PersistedApp {
  if (!isLegacyPersistedApp(value, portMin, portMax)) return false;
  const { hostLabel, hostGen, registrationGen } = value as Record<
    string,
    unknown
  >;
  return (
    typeof hostLabel === "string" &&
    hostLabel.length > 0 &&
    hostLabel.length <= MAX_APP_NAME_LENGTH &&
    APP_NAME_PATTERN.test(hostLabel) &&
    isGeneration(hostGen) &&
    (registrationGen === undefined ||
      (isGeneration(registrationGen) && registrationGen >= hostGen))
  );
}

// One ledger row. `label` is re-derived from `name` and `gen` rather than
// trusted, so a hand-edited row cannot claim `foo` generation 2 is called
// `bar`, which is the one lie that would let an origin be reissued.
function isIssuedLabel(value: unknown): value is IssuedLabel {
  if (!isPlainObject(value)) return false;
  const { label, name, gen, issuedAt, certAdmittedAt, registrationGen } = value;
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= MAX_APP_NAME_LENGTH &&
    APP_NAME_PATTERN.test(name) &&
    isGeneration(gen) &&
    typeof label === "string" &&
    label.length <= MAX_APP_NAME_LENGTH &&
    label === labelFor(name, gen) &&
    isFiniteNumber(issuedAt) &&
    (registrationGen === undefined ||
      (isGeneration(registrationGen) && registrationGen >= gen)) &&
    // Absent is the normal case for old rows and every label nobody has visited
    // yet. Present must be Date.now()-shaped: a non-integer or negative value is
    // damage, and the row is refused rather than reinterpreted. This is
    // validation, not a trust boundary - anyone who can edit apps.json can write
    // a plausible admission, and that is not a threat this defends against.
    (certAdmittedAt === undefined ||
      (Number.isSafeInteger(certAdmittedAt) && (certAdmittedAt as number) >= 0))
  );
}

// Read apps.json in either shape it can have on disk.
//
// LEGACY (a bare array, what every released version wrote): the records carry
// no labels, so generation-1 labels are hydrated in memory - `hostLabel` is the
// name, `hostGen` is 1 - and the ledger is seeded from the live apps, each row
// dated from the app's own `createdAt` (the best surviving evidence of when the
// origin started being used). Nothing is written: this is a read path, it has
// to work on a read-only state directory, and the first registration, update or
// delete persists the envelope anyway. Labels of apps deleted BEFORE this
// existed are unrecoverable - nothing ever recorded them - so a legacy office
// starts its ledger from what is still live, which is the most it can know.
//
// ENVELOPE: read as written, with no such generosity. An envelope missing its
// ledger is corruption, not a legacy file to be helpfully seeded: no released
// version ever wrote one, so the only way to get one is damage or a hand edit,
// and seeding it from the live apps would silently forget every retired origin.
function loadState(
  file: string,
  dataRoot: string,
  portMin: number,
  portMax: number,
): RegistryState {
  const parsed = readStateFile(file);
  if (parsed === undefined) return { apps: [], issuedLabels: [] };

  const hydrate = (apps: PersistedApp[], issued: IssuedLabel[]): AppRecord[] =>
    // Hydrate the derived path. This is the ONLY place an app's data directory
    // comes from, so it is always the registry's own.
    apps.map((app) => {
      // App sessions survive a restart (app-auth.ts), and after a rollback a
      // re-registered app can derive the same generation as the app it
      // replaced. A stored session still cannot open it: every app-session
      // check also compares the app's createdAt, which a register always
      // changes (the same incarnation key as app-secrets.ts, asks.ts,
      // app-proxy-secret.ts and isomux-office.ts). Keep createdAt set only at
      // registration, or replace this derivation with a stored migration.
      // Never derive below any generation the record or lineage already shows.
      const visible = Math.max(
        app.registrationGen ?? app.hostGen,
        ...issued
          .filter((row) => row.name === app.name)
          .map((row) => row.registrationGen ?? row.gen),
      );
      // inboxAccess was the app's switch into its owner's asks (task
      // 4a1e58c9), written by v2026.10.29 and retired by task 4dce5b39. It is
      // dropped here so it never reaches the wire and the next persist omits it.
      const {
        registrationGen: _persisted,
        inboxAccess: _retired,
        ...record
      } = app as PersistedApp & { inboxAccess?: unknown };
      return withRegistrationGeneration(
        {
          ...record,
          dataDir: join(dataRootOf(dataRoot, app.userId), app.name),
        },
        visible,
      );
    });

  if (Array.isArray(parsed)) {
    for (const record of parsed) {
      if (!isLegacyPersistedApp(record, portMin, portMax)) {
        throw corrupt(file, "contains an entry that is not a valid app record");
      }
    }
    const apps = (parsed as LegacyPersistedApp[]).map((app) => ({
      ...app,
      hostLabel: app.name,
      hostGen: 1,
    }));
    return {
      apps: hydrate(
        apps,
        apps.map((app) => ({
          label: app.hostLabel,
          name: app.name,
          gen: app.hostGen,
          issuedAt: app.createdAt,
        })),
      ),
      issuedLabels: apps.map((app) => ({
        label: app.hostLabel,
        name: app.name,
        gen: app.hostGen,
        issuedAt: app.createdAt,
      })),
    };
  }

  if (!isPlainObject(parsed)) {
    throw corrupt(file, "neither a JSON array nor an object");
  }
  const { apps, issuedLabels } = parsed;
  if (!Array.isArray(apps)) throw corrupt(file, '"apps" is not an array');
  if (!Array.isArray(issuedLabels)) {
    throw corrupt(file, '"issuedLabels" is not an array');
  }
  for (const record of apps) {
    if (!isPersistedApp(record, portMin, portMax)) {
      throw corrupt(file, "contains an entry that is not a valid app record");
    }
  }
  for (const entry of issuedLabels) {
    if (!isIssuedLabel(entry)) {
      throw corrupt(file, "contains an entry that is not a valid issued label");
    }
  }
  return {
    apps: hydrate(apps as PersistedApp[], issuedLabels as IssuedLabel[]),
    issuedLabels: issuedLabels as IssuedLabel[],
  };
}

// Cross-record invariants. Each record can be individually well-formed while
// the set of them is impossible, and an impossible set is exactly the state in
// which two LIVE apps end up sharing a name or a port.
// A whole issuance as one comparable key. Serialized rather than concatenated
// with a separator, so there is no character to pick that a part might one day
// be allowed to contain.
const tupleKey = (label: string, name: string, gen: number): string =>
  JSON.stringify([label, name, gen]);

function assertConsistent(state: RegistryState, where: string): void {
  const bad = (why: string): never => {
    throw corrupt(where, why);
  };
  // The ledger first, because the app checks below are answered out of it.
  // Keyed by the WHOLE tuple, not by the label: `foo-g2` is an ambiguous
  // string - it is what `foo` generation 2 is called and also what an app
  // literally named `foo-g2` would be called - and an app matched against the
  // wrong one of those is an app sharing an origin with its predecessor.
  const issuedTuples = new Set<string>();
  const issuedLabels = new Set<string>();
  for (const entry of state.issuedLabels) {
    if (issuedLabels.has(entry.label)) {
      bad(`the label "${entry.label}" is recorded as issued twice`);
    }
    issuedLabels.add(entry.label);
    issuedTuples.add(tupleKey(entry.label, entry.name, entry.gen));
  }

  const liveNames = new Set<string>();
  const liveByPort = new Map<number, string>();
  const liveByLabel = new Map<string, string>();
  for (const app of state.apps) {
    if (liveNames.has(app.name)) bad(`two live apps named "${app.name}"`);
    liveNames.add(app.name);
    const clash = liveByPort.get(app.port);
    if (clash !== undefined) {
      bad(`"${clash}" and "${app.name}" both claim port ${app.port}`);
    }
    liveByPort.set(app.port, app.name);
    const sameLabel = liveByLabel.get(app.hostLabel);
    if (sameLabel !== undefined) {
      bad(`"${sameLabel}" and "${app.name}" both answer to "${app.hostLabel}"`);
    }
    liveByLabel.set(app.hostLabel, app.name);
    if (app.hostLabel !== labelFor(app.name, app.hostGen)) {
      bad(
        `"${app.name}" generation ${app.hostGen} cannot be called "${app.hostLabel}"`,
      );
    }
    // A live app whose exact issuance is missing means the ledger has lost
    // track of an origin that is in use, and the next registration could
    // reissue it.
    if (!issuedTuples.has(tupleKey(app.hostLabel, app.name, app.hostGen))) {
      bad(`"${app.hostLabel}" is in use by "${app.name}" but never issued`);
    }
    // The last row is the lineage address (issuance order; see AppsFile).
    const latest = [...state.issuedLabels]
      .reverse()
      .find((row) => row.name === app.name);
    if (!latest) {
      bad(`"${app.name}" has no issued label lineage`);
      continue;
    }
    if (latest.label !== app.hostLabel || latest.gen !== app.hostGen) {
      bad(`"${app.name}" is not using its most recently issued label`);
    }
    const visibleRegistration = Math.max(
      ...state.issuedLabels
        .filter((row) => row.name === app.name)
        .map((row) => row.registrationGen ?? row.gen),
    );
    if (appRegistrationGeneration(app) !== visibleRegistration) {
      bad(`"${app.name}" does not match its registration generation`);
    }
  }
}

// Drop the derived field on the way back to disk, so apps.json never carries a
// dataDir for a later load to have to trust.
function strip(app: AppRecord): PersistedApp {
  const { dataDir: _derived, ...persisted } = app;
  return {
    ...persisted,
    registrationGen: appRegistrationGeneration(app),
  };
}

function writeStateFile(file: string, value: unknown): void {
  try {
    atomicWriteFileSync(file, JSON.stringify(value, null, 2));
  } catch (err) {
    // Never swallowed: a registration or a removal that was not written did not
    // happen, and the caller must hear about it.
    console.error(`[app-registry] failed to write ${file}:`, err);
    // Deliberately does NOT promise that nothing changed: a delete sets the
    // data directory aside before it removes the record, so this failing means
    // something DID change. The file and the underlying error are in the server
    // log; the caller gets the honest version.
    throw new AppRegistryError(
      "persist_failed",
      "the app registry could not complete the write; inspect server logs and retry",
    );
  }
}

// Set a deleted app's data directory aside, so the next app to take the name
// starts with an empty one.
//
// The data is KEPT, not destroyed: a delete that silently burns whatever the
// app wrote is unrecoverable. But `dataDir` is derived from the name, so
// leaving it in place would hand the previous app's files to the next
// registration - and since names are claimable by anyone, that next
// registration can belong to a different user. Moving it is what keeps "the
// data survives" and "the next app starts clean" from being in tension.
//
// `.retired` cannot collide with an app's own directory: a name must start with
// a letter or digit, so no app is ever called `.retired`.
function archiveDataDir(dataRoot: string, name: string, at: number): void {
  const from = join(dataRoot, name);
  // Never created, or already moved by a delete that got this far and then
  // failed on the record write. Both mean there is nothing to set aside, and a
  // retried delete has to be able to get past this line.
  if (!existsSync(from)) return;
  const retiredRoot = join(dataRoot, ".retired");
  mkdirSync(retiredRoot, { recursive: true });
  // The timestamp alone is not unique: register/delete twice inside one
  // millisecond - or under an injected clock that does not move - and the
  // second rename would land on the first archive. Renaming a directory onto an
  // existing one either throws (non-empty) or silently replaces it (empty), and
  // silently replacing kept data is the worse of the two, so the suffix walks
  // until the path is free.
  let to = join(retiredRoot, `${name}-${at}`);
  for (let n = 2; existsSync(to); n++) {
    to = join(retiredRoot, `${name}-${at}-${n}`);
  }
  renameSync(from, to);
}

// The data of an app whose owner has their own OS user
// (member-os-user-design.md, slice 3b): in their agent space, made and set
// aside through their runner, since their app cannot write the office's
// folder. Set at boot (office-managers.ts); null: every app's data is in the
// registry's own data folder.
export interface MemberAppData {
  // The data root of `userId`'s apps, or null for the registry's own.
  rootFor(userId: string | null): string | null;
  // Make the folder as the member. Throws when it cannot.
  make(userId: string, path: string): void;
  // Set `name`'s folder under `root` aside (archiveDataDir's rule), as the
  // member. Throws when it cannot.
  retire(userId: string, root: string, name: string, at: number): void;
}

let memberAppData: MemberAppData | null = null;

export function setMemberAppData(next: MemberAppData | null): void {
  memberAppData = next;
}

function dataRootOf(dataRoot: string, userId: string | null): string {
  return memberAppData?.rootFor(userId) ?? dataRoot;
}

export interface RegisterAppInput {
  name: string;
  command: string;
  // Absolute and already verified to exist by the caller (the route handler
  // runs the same validateCwd the spawn path uses). Re-asserted here so a
  // future caller cannot skip it.
  cwd: string;
  // The register route requires both and checks them against the server.
  memoryMb?: number;
  cpus?: number;
  description?: string;
  userId: string | null;
  username: string | null;
  createdBy: string;
  createdByAgentId?: string;
}

// A patch over the fields an app may change. An absent key leaves the
// field alone; `description: null` removes it (see AppUpdateReq for why absence
// and the empty string are different answers).
export interface UpdateAppInput {
  command?: string;
  cwd?: string;
  memoryMb?: number;
  cpus?: number;
  description?: string | null;
  messageTargetAgentId?: string;
  // Resolved together from a live agent by the route handler.
  creator?: { id: string; name: string };
  // A new owning member (an agent manager transfer, task 6a9deaba).
  owner?: { userId: string; username: string };
  // Set by the thumbnail upload, never by PATCH.
  thumbnailUpdatedAt?: number;
  // true sets the flag; false removes the key.
  archived?: boolean;
  // Sets the record's run intent (AppRecord.shouldRun).
  shouldRun?: boolean;
  // AppRecord.ranBeforeMove; null removes the key. A patch with shouldRun and
  // no value here removes it too.
  ranBeforeMove?: boolean | null;
  // true sets the flag; false removes the key. Only setAppIsolated
  // (app-isolation.ts) passes it.
  isolated?: boolean;
  // As isolated. Only app-public.ts passes it.
  public?: boolean;
}

export interface AppRegistry {
  // Every live app, registration order.
  list(): AppRecord[];
  get(name: string): AppRecord | null;
  // Reserve a name + port, create the data dir, persist the record. Throws
  // AppRegistryError on any refusal or failure.
  register(input: RegisterAppInput): AppRecord;
  // Change the mutable fields on a registered app. Returns the
  // updated record, or null when no live app has that name. Throws
  // AppRegistryError on any refusal or failure.
  update(name: string, patch: UpdateAppInput): AppRecord | null;
  // Delete an app: set its data directory aside, then drop the record, freeing
  // its name and port for reuse. Its hostname label stays in the ledger and is
  // reused by the next registration of that lineage. Returns the removed
  // record, or null when no app has that name.
  remove(name: string): AppRecord | null;
  // Request-time certificate gate. This is a pure live-label predicate.
  isLiveHostLabel(label: string): boolean;
}

export interface AppRegistryOptions {
  // Registry root; defaults to STATE_ROOT/apps. Resolved to an absolute path so
  // the dataDir handed to an app is absolute no matter how this was passed.
  dir?: string;
  now?: () => number;
  probePort?: (port: number) => boolean;
  portMin?: number;
  portMax?: number;
}

export function createAppRegistry(
  options: AppRegistryOptions = {},
): AppRegistry {
  const dir = resolve(options.dir ?? join(STATE_ROOT, "apps"));
  const appsFile = join(dir, "apps.json");
  const dataRoot = join(dir, "data");
  const now = options.now ?? (() => Date.now());
  const probePort = options.probePort ?? bindProbe;
  const portMin = options.portMin ?? APP_PORT_MIN;
  const portMax = options.portMax ?? APP_PORT_MAX;
  if (
    !Number.isInteger(portMin) ||
    !Number.isInteger(portMax) ||
    portMin < 1 ||
    portMax > 65_535 ||
    portMin > portMax
  ) {
    throw new Error(`invalid app port range ${portMin}-${portMax}`);
  }

  // The ONE way any operation reads state: the file, validated per-record and
  // then as a set. Every public method starts here - including the reads,
  // because a read answered off a file the registry cannot vouch for is the
  // most convincing wrong answer it can give.
  const snapshot = (): RegistryState => {
    const state = loadState(appsFile, dataRoot, portMin, portMax);
    assertConsistent(state, appsFile);
    return state;
  };

  // The one way state goes back to disk: records and ledger together, always.
  const persist = (state: RegistryState): void =>
    writeStateFile(appsFile, {
      apps: state.apps.map(strip),
      issuedLabels: state.issuedLabels,
    } satisfies AppsFile);

  return {
    list: () => snapshot().apps,

    get(name) {
      return snapshot().apps.find((a) => a.name === name) ?? null;
    },

    register(input) {
      assertMemberOpen(input.userId);
      const nameError = checkAppName(input.name);
      if (nameError) throw nameError;

      assertCommand(input.command);
      assertCwd(input.cwd);
      if (input.description !== undefined) assertDescription(input.description);

      // The whole registry is read and validated BEFORE anything is written, so
      // a corrupt registry refuses the registration instead of half-applying it.
      const state = snapshot();
      const apps = state.apps;

      if (apps.length >= MAX_REGISTERED_APPS) {
        throw new AppRegistryError(
          "app_limit_reached",
          `this office already has ${MAX_REGISTERED_APPS} registered apps; delete one to register another`,
        );
      }
      if (apps.some((a) => a.name === input.name)) {
        throw new AppRegistryError(
          "name_taken",
          `an app named "${input.name}" is already registered`,
        );
      }
      // The reverse collision: the requested name is a hostname some OTHER app
      // has already held. Refused rather than suffixed - the allocation walk
      // below would keep it safe by landing on `<name>-g2`, but an app whose
      // address is the corpse of an unrelated app's address, spelled twice over,
      // is a confusion worth refusing outright. A name colliding with its OWN
      // earlier generations is the ordinary recycle path and passes through
      // here; a name a LIVE app holds was refused as `name_taken` above.
      const foreignOrigin = state.issuedLabels.find(
        (e) => e.label === input.name && e.name !== input.name,
      );
      if (foreignOrigin) {
        throw new AppRegistryError(
          "origin_retired",
          `"${input.name}" was the address of the app "${foreignOrigin.name}", ` +
            `so it stays retired and cannot be taken as a name; choose another`,
        );
      }
      // Only LIVE ports are off limits. A deleted app's port is free the moment
      // its record goes, so the lowest gap is the next port handed out.
      const port = allocatePort(
        new Set(apps.map((a) => a.port)),
        probePort,
        portMin,
        portMax,
      );
      // The most recently ISSUED label - the last row, in issuance order (see
      // AppsFile) - is the stable lineage address. This includes a label an
      // old rolled-back server issued while no app was live; adopting it
      // preserves the URL browsers actually saw.
      const lineageIndexes = state.issuedLabels
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.name === input.name);
      const latest = lineageIndexes.at(-1) ?? null;
      const label = latest?.row.label ?? input.name;
      const gen = latest?.row.gen ?? 1;
      const registrationGen =
        latest === null
          ? 1
          : Math.max(
              ...lineageIndexes.map(
                ({ row }) => row.registrationGen ?? row.gen,
              ),
            ) + 1;

      // Data dir first, record second: an orphan directory after a failed
      // record write is recoverable, a record pointing at a directory that was
      // never created is not. It is empty even when the name has been used
      // before, because delete sets the old one aside (see archiveDataDir).
      const memberRoot = memberAppData?.rootFor(input.userId) ?? null;
      const dataDir = join(memberRoot ?? dataRoot, input.name);
      try {
        if (memberRoot !== null && input.userId)
          memberAppData!.make(input.userId, dataDir);
        else mkdirSync(dataDir, { recursive: true });
      } catch (err) {
        console.error(`[app-registry] failed to create ${dataDir}:`, err);
        throw new AppRegistryError(
          "persist_failed",
          "the app's data directory could not be created; nothing was registered",
        );
      }

      // ONE clock reading for the record and its issuance, so the ledger row
      // and the app it belongs to are dated the same moment rather than two
      // milliseconds that happen to be adjacent.
      const at = now();
      const persisted: PersistedApp = {
        name: input.name,
        hostLabel: label,
        hostGen: gen,
        port,
        command: input.command,
        cwd: input.cwd,
        ...(input.memoryMb !== undefined ? { memoryMb: input.memoryMb } : {}),
        ...(input.cpus !== undefined ? { cpus: input.cpus } : {}),
        // `!== undefined`, not truthiness: an empty description is a value the
        // caller sent, and normalizing it away would make the response disagree
        // with the request.
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        userId: input.userId,
        username: input.username,
        createdBy: input.createdBy,
        ...(input.createdByAgentId
          ? { createdByAgentId: input.createdByAgentId }
          : {}),
        ...(input.createdByAgentId
          ? { messageTargetAgentId: input.createdByAgentId }
          : {}),
        createdAt: at,
        // Registration installs and starts the app.
        shouldRun: true,
        registrationGen,
      };
      const { registrationGen: _serverHeld, ...publicRecord } = persisted;
      const live = withRegistrationGeneration(
        { ...publicRecord, dataDir },
        registrationGen,
      );
      const issuedLabels =
        latest === null
          ? [
              ...state.issuedLabels,
              {
                label,
                name: input.name,
                gen,
                issuedAt: at,
                certAdmittedAt: at,
                registrationGen,
              },
            ]
          : state.issuedLabels.map((row, index) =>
              index === latest.index ? { ...row, registrationGen } : row,
            );
      // Record and issuance in the same write: a registration that landed
      // without its ledger row would leave the next one free to reissue this
      // app's own address.
      persist({
        apps: [...apps, live],
        issuedLabels,
      });
      return live;
    },

    // The cure for a typo that would otherwise cost the app its address.
    // Everything that makes the app THE app - name, port, data directory,
    // ownership - is untouched by construction: only the
    // patchable fields are ever copied over, and the record keeps its
    // position in the file so registration order still reads as registration
    // order.
    update(name, patch) {
      if (patch.owner) assertMemberOpen(patch.owner.userId);
      // Validated BEFORE the snapshot, exactly as register does: a bad patch
      // must be refused the same way whether or not the registry is readable,
      // and a rejected patch must not have read anything to reject.
      if (patch.command !== undefined) assertCommand(patch.command);
      if (patch.cwd !== undefined) assertCwd(patch.cwd);
      if (patch.description !== undefined && patch.description !== null) {
        assertDescription(patch.description);
      }
      if (
        patch.thumbnailUpdatedAt !== undefined &&
        (!Number.isSafeInteger(patch.thumbnailUpdatedAt) ||
          patch.thumbnailUpdatedAt < 0)
      ) {
        throw new Error("thumbnailUpdatedAt must be a whole number of ms");
      }

      const state = snapshot();
      const apps = state.apps;
      const index = apps.findIndex((a) => a.name === name);
      if (index < 0) return null;

      const updated: AppRecord = {
        ...apps[index],
        ...(patch.creator
          ? {
              createdByAgentId: patch.creator.id,
              createdBy: patch.creator.name,
            }
          : {}),
        ...(patch.owner
          ? { userId: patch.owner.userId, username: patch.owner.username }
          : {}),
        ...(patch.command !== undefined ? { command: patch.command } : {}),
        ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
        ...(patch.memoryMb !== undefined ? { memoryMb: patch.memoryMb } : {}),
        ...(patch.cpus !== undefined ? { cpus: patch.cpus } : {}),
        ...(patch.messageTargetAgentId !== undefined
          ? { messageTargetAgentId: patch.messageTargetAgentId }
          : {}),
        ...(patch.thumbnailUpdatedAt !== undefined
          ? { thumbnailUpdatedAt: patch.thumbnailUpdatedAt }
          : {}),
      };
      // An explicit target wins. Legacy records keep their absent target and
      // therefore follow the new creator through the existing send fallback.
      if (
        patch.creator &&
        patch.messageTargetAgentId === undefined &&
        apps[index].messageTargetAgentId !== undefined &&
        apps[index].messageTargetAgentId === apps[index].createdByAgentId
      ) {
        updated.messageTargetAgentId = patch.creator.id;
      }
      if (patch.archived === true) updated.archived = true;
      else if (patch.archived === false) delete updated.archived;
      // false is kept, not deleted: absent means "not seeded yet", which the
      // boot would overwrite from the runtime state (app-run-intent.ts).
      if (patch.shouldRun !== undefined) updated.shouldRun = patch.shouldRun;
      if (typeof patch.ranBeforeMove === "boolean")
        updated.ranBeforeMove = patch.ranBeforeMove;
      else if (patch.shouldRun !== undefined || patch.ranBeforeMove === null)
        delete updated.ranBeforeMove;
      if (patch.isolated === true) updated.isolated = true;
      else if (patch.isolated === false) delete updated.isolated;
      if (patch.public === true) updated.public = true;
      else if (patch.public === false) delete updated.public;
      withRegistrationGeneration(
        updated,
        appRegistrationGeneration(apps[index]),
      );
      // Three-way: absent leaves it, a string sets it, null removes the key
      // entirely. `delete` rather than assigning undefined, so what is written
      // is a record with no description at all rather than one carrying an
      // explicit `"description": undefined` that JSON.stringify would drop but
      // every intermediate comparison would see.
      if (patch.description === null) delete updated.description;
      else if (patch.description !== undefined) {
        updated.description = patch.description;
      }

      // The ledger goes back untouched: nothing an update can change affects
      // which origins have been handed out.
      persist({
        apps: apps.map((a, i) => (i === index ? updated : a)),
        issuedLabels: state.issuedLabels,
      });
      return updated;
    },

    remove(name) {
      const state = snapshot();
      const apps = state.apps;
      const record = apps.find((a) => a.name === name);
      if (!record) return null;

      // The data directory is set aside BEFORE the record goes, and always from
      // the STORED record's own name - never from the caller's string. Order
      // matters the same way it did when this wrote a tombstone: everything
      // that can fail happens while the app is still registered, so any failure
      // leaves a delete that is incomplete and RETRYABLE rather than one that
      // committed and lost track of the data it was supposed to keep. (By this
      // point the route has already torn the unit down, so the app in that
      // window is stopped and unstartable - the retry is the only path out of
      // it, and it converges: the archive step is a no-op once the directory
      // has moved.)
      try {
        const memberRoot = memberAppData?.rootFor(record.userId) ?? null;
        if (memberRoot !== null && record.userId)
          memberAppData!.retire(record.userId, memberRoot, record.name, now());
        else archiveDataDir(dataRoot, record.name, now());
      } catch (err) {
        console.error(
          `[app-registry] failed to set aside the data directory for "${record.name}":`,
          err,
        );
        throw new AppRegistryError(
          "persist_failed",
          `the app's data directory could not be set aside, so "${record.name}" was not deleted; inspect server logs and retry`,
        );
      }
      // The record goes, the ISSUANCE stays. That asymmetry is the whole point:
      // the name and the port come back to the pool, and the address does not,
      // so whoever takes the name next is served somewhere this app never was.
      persist({
        apps: apps.filter((a) => a.name !== record.name),
        issuedLabels: state.issuedLabels,
      });
      return record;
    },

    isLiveHostLabel(label) {
      const state = snapshot();
      const app = state.apps.find((a) => a.hostLabel === label);
      if (!app) return false;
      // The exact ISSUANCE, not just the label: the tuple is what the registry
      // treats as an app's identity. assertConsistent has already refused any
      // file where a live app's tuple is missing, so this cannot be null on
      // validated state - the check is here so the guarantee is LOCAL to the
      // code that depends on it, and a future change to that invariant fails
      // closed here.
      const row = state.issuedLabels.find(
        (e) =>
          e.label === label && e.name === app.name && e.gen === app.hostGen,
      );
      if (!row) return false;
      // Presence, not a timestamp comparison: an established label never
      // consults the clock, so no traffic, restart or clock movement can take
      // it away.
      return true;
    },
  };
}

// The test preload claims a process-exclusive port block before this module is
// imported. Both values must be present and valid; a partial or malformed seam
// fails closed instead of silently restoring the shared production window.
export function parseTestAppPortRange(
  rawMin: string | undefined,
  rawMax: string | undefined,
  isTestRunner: boolean,
): Pick<AppRegistryOptions, "portMin" | "portMax"> {
  if (rawMin === undefined && rawMax === undefined) return {};
  if (!isTestRunner) {
    throw new Error("test app port range is only valid under the test preload");
  }
  if (rawMin === undefined || rawMax === undefined) {
    throw new Error("incomplete test app port range");
  }
  if (!/^\d+$/.test(rawMin) || !/^\d+$/.test(rawMax)) {
    throw new Error(`invalid test app port range ${rawMin}-${rawMax}`);
  }
  const portMin = Number(rawMin);
  const portMax = Number(rawMax);
  return { portMin, portMax };
}

// Production singleton over STATE_ROOT/apps. Constructing it touches no disk;
// the directory is created on the first write. Locally constructed registries
// keep the production window unless their caller explicitly supplies a range.
export const appRegistry: AppRegistry = createAppRegistry(
  parseTestAppPortRange(
    process.env.ISOMUX_TEST_APP_PORT_MIN,
    process.env.ISOMUX_TEST_APP_PORT_MAX,
    process.env.ISOMUX_TEST_PRELOAD === "1",
  ),
);
