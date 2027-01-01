// The walk of routes-request-ids*.test.ts: the requests of one route for one
// of Bob's callers, and what each may answer and change. Each case differs
// from the request that succeeds in one field: the id of Carol's item of the
// same kind, or an id of no valid shape.

import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { appRegistry } from "../app-registry.ts";
import { OFFICE_DATABASE, officeAuditStore } from "../audit-store.ts";
import { _test as codexHook } from "../backends/codex/safety-hook-install.ts";
import { authorizeRoute } from "../routes/executor.ts";
import { ALL_ROUTES, type RouteDef } from "../routes/table.ts";
import {
  FIELDS,
  PATH_FIELDS,
  REQUESTS,
  HEADERS,
  OWNER_ONLY,
  type Answer,
  type Build,
  type FieldClass,
  type RequestRow,
  type Variant,
} from "./request-id-rows.ts";
import {
  MAKE,
  MARK,
  callersOf,
  clearBob,
  giveBots,
  openWorld,
  spawnFor,
  type Caller,
  type CallerName,
  type Kind,
  type Parent,
  type World,
} from "./request-id-world.ts";
import type { TestSocket } from "./harness.ts";
import {
  readRouteFields,
  type RequestField,
  type RouteFields,
} from "./route-request-fields.ts";

// The row of a field in FIELDS or PATH_FIELDS. A row with the route's name
// wins.
export function classKey(route: RouteDef, field: RequestField): string {
  const rows = field.in === "path" ? PATH_FIELDS : FIELDS;
  const name = field.in === "path" ? pathKey(route, field.name) : field.name;
  for (const key of [`${route.opId} ${field.name}`, name])
    if (key in rows) return key;
  throw new Error(
    `${route.opId}: the ${field.in} field "${field.name}" has no row in request-id-rows/fields.ts`,
  );
}

export const classOf = (route: RouteDef, field: RequestField): FieldClass =>
  (field.in === "path" ? PATH_FIELDS : FIELDS)[classKey(route, field)];

export function pathKey(route: RouteDef, param: string): string {
  const segments = route.path.split("/");
  const at = segments.indexOf(`:${param}`);
  const word = segments.slice(0, at).findLast((s) => !s.startsWith(":"));
  if (param === "id" && word === "chat")
    return segments.includes("rooms") ? "rooms chat/:id" : "users chat/:id";
  if (param === "logEntryId")
    return segments.includes("runs")
      ? "runs messages/:logEntryId"
      : "messages/:logEntryId";
  if (word === "routes") return `${segments[2]} routes/:routeId`;
  if (route.path.startsWith("/api/app/asks")) return "app asks/:askId";
  if (
    route.path.startsWith("/api/files/") ||
    route.path.startsWith("/api/images/")
  )
    return `${word}/:${param}`;
  if (param === "filename")
    return `${segments
      .slice(2, at - 1)
      .filter((s) => !s.startsWith(":"))
      .join(" ")} files/:filename`.trim();
  return `${word}/:${param}`;
}

export const itemOf = (route: RouteDef, field: RequestField): Kind | null => {
  const found = classOf(route, field);
  return "item" in found ? found.item : null;
};

// A record without the times that move by themselves.
const still = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "lastSeenAt" in value
    ? { ...value, lastSeenAt: 0 }
    : value;

// A parsed body, read by field name.
type Json = ReturnType<typeof JSON.parse>;

// Carol's items, one of each kind.
export type Theirs = Record<Kind, string>;

export async function carolsItems(w: World): Promise<Theirs> {
  const { carol } = w;
  const agentId = (await spawnFor(w, carol)).id;
  const app = await MAKE.app(w, carol, {});
  const cronjobId = await MAKE.schedule(w, carol, {});
  const parent: Parent = {
    agentId,
    roomId: carol.room,
    cronjobId,
    runId: await MAKE.run(w, carol, { cronjobId }),
    username: w.owner.name,
    appToken: w.srv.appSupervisor.tokenFiles.get(app)!,
  };
  const items: Record<string, string> = {
    agent: agentId,
    app,
    schedule: cronjobId,
    run: parent.runId!,
    room: carol.room,
  };
  // The queued message last: her agent then holds one turn to the end.
  const kinds = (Object.keys(MAKE) as Kind[]).filter(
    (kind) => kind !== "queuedMessage",
  );
  for (const kind of [...kinds, "queuedMessage"] as Kind[]) {
    items[kind] ??= await MAKE[kind](w, carol, parent);
    if (kind === "ask") parent.askId = items[kind];
  }
  return items as Theirs;
}

// Two entries made in one tick of the kernel's file clock leave a folder with
// one time stamp, so a listing is used again only when that stamp was older
// than this before the folder was read.
const SETTLED_MS = 50;

// The entries of a folder; `link` is where a symbolic link points.
interface Listing {
  stamp: string;
  settled: boolean;
  entries: { name: string; kind: "dir" | "file" | "link"; link?: string }[];
}

// The state folder and the agents' work folder: each file's text, read again
// only when it changed.
export class State {
  #listed = new Map<string, Listing>();
  #seen = new Map<string, { stamp: string; text: string; hers?: string[] }>();
  #last?: { files: Map<string, string>; changes: number; part: string };
  constructor(
    // By the first part of a file's name here.
    readonly roots: Record<string, string>,
    // Carol's ids and her mark: what makes a line or a record hers.
    readonly hers: readonly string[],
    // A record or a line of Bob's is his, also with an id of hers in it.
    readonly bobId: string,
  ) {}

  // Its ctime, which no program sets back, changes with each entry that comes,
  // goes or gets another name.
  #list(dir: string): Listing["entries"] {
    const s = statSync(dir, { bigint: true });
    const stamp = `${s.ino}:${s.ctimeNs}`;
    const known = this.#listed.get(dir);
    if (known?.settled && known.stamp === stamp) return known.entries;
    const settled = Date.now() - Number(s.ctimeMs) > SETTLED_MS;
    const entries: Listing["entries"] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const { name } = entry;
      if (entry.isDirectory()) entries.push({ name, kind: "dir" });
      else if (entry.isSymbolicLink())
        entries.push({
          name,
          kind: "link",
          link: readlinkSync(join(dir, name)),
        });
      else if (entry.isFile()) entries.push({ name, kind: "file" });
    }
    this.#listed.set(dir, { stamp, settled, entries });
    return entries;
  }

  files(): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (prefix: string, root: string, dir = root) => {
      for (const entry of this.#list(dir)) {
        const path = join(dir, entry.name);
        if (entry.kind === "dir") {
          walk(prefix, root, path);
          continue;
        }
        const rel = prefix + relative(root, path);
        if (rel.startsWith(OFFICE_DATABASE)) continue;
        if (entry.link !== undefined) {
          out.set(rel, entry.link);
          continue;
        }
        let stamp: string;
        try {
          const s = statSync(path, { bigint: true });
          stamp = `${s.ino}:${s.size}:${s.mtimeNs}`;
        } catch {
          continue;
        }
        let known = this.#seen.get(rel);
        if (known?.stamp !== stamp) {
          known = { stamp, text: readFileSync(path, "latin1") };
          this.#seen.set(rel, known);
        }
        out.set(rel, known.text);
      }
    };
    for (const [prefix, root] of Object.entries(this.roots)) walk(prefix, root);
    return out;
  }

  isHers(text: string): boolean {
    return this.hers.some((id) => text.includes(id));
  }

  // Her part: her files whole, and her records in the shared ones.
  herPart(files = this.files()): string {
    const { db } = officeAuditStore();
    const { n } = db.query("SELECT total_changes() AS n").get() as {
      n: number;
    };
    const last = this.#last;
    if (
      last?.changes === n &&
      last.files.size === files.size &&
      [...files].every(([rel, text]) => last.files.get(rel) === text)
    )
      return last.part;
    const part = this.#readPart(files);
    this.#last = { files, changes: n, part };
    return part;
  }

  #readPart(files: Map<string, string>): string {
    const out: string[] = [];
    for (const [rel, text] of files) {
      if (rel.includes(this.bobId)) continue;
      const known = this.#seen.get(rel);
      if (known?.text === text)
        out.push(...(known.hers ??= this.#ofFile(rel, text)));
      else out.push(...this.#ofFile(rel, text));
    }
    const { db } = officeAuditStore();
    const tables = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    for (const { name } of tables) {
      if (name.startsWith("audit")) continue;
      for (const row of db.query(`SELECT * FROM "${name}"`).all()) {
        const text = JSON.stringify(row);
        if (this.isHers(text)) out.push(`${name} ${text}`);
      }
    }
    // A copied chat has the same line twice.
    return [...new Set(out)].sort().join("\n");
  }

  #ofFile(rel: string, text: string): string[] {
    if (this.isHers(rel)) return [`${rel}\n${text}`];
    if (!this.isHers(text)) return [];
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return text
        .split("\n")
        .filter(
          (l) => this.isHers(l) && !l.includes(`"userId":"${this.bobId}"`),
        );
    }
    const out: string[] = [];
    this.#records(rel, json, out);
    return out;
  }

  // The smallest records that hold an id of hers, by where they are: the value
  // under a key that names her item, the object with a text of hers, the item
  // of a list.
  #records(at: string, json: unknown, out: string[]): void {
    if (typeof json !== "object" || json === null) {
      if (typeof json === "string" && this.isHers(json))
        out.push(`${at} ${json}`);
      return;
    }
    const list = Array.isArray(json);
    if (
      !list &&
      Object.entries(json).some(
        ([key, v]) =>
          key !== this.bobId && typeof v === "string" && this.isHers(v),
      )
    ) {
      out.push(`${at} ${JSON.stringify(still(json))}`);
      return;
    }
    for (const [key, value] of Object.entries(json)) {
      if (key === this.bobId) continue;
      if (!list && this.isHers(key))
        out.push(`${at}.${key} ${JSON.stringify(still(value))}`);
      else this.#records(list ? at : `${at}.${key}`, value, out);
    }
  }
}

// Bob's request for a route, with his items in every id field.
export interface Ready {
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  kinds?: Record<string, Kind | null>;
  own?: RequestRow["own"];
  provenBy?: RequestRow["provenBy"];
}

function buildOf(
  w: World,
  caller: Caller,
  params: Record<string, string>,
): Build {
  const { self } = caller;
  const parent: Parent = {
    roomId: w.bob.room,
    username: w.owner.name,
    maker: self.agentId ?? self.ownerAgentId,
    appToken:
      caller.name === "app" ? caller.auth.Authorization.slice(7) : undefined,
  };
  return {
    w,
    bob: w.bob,
    caller,
    params,
    parent,
    make: (kind, more = {}) => MAKE[kind](w, w.bob, { ...parent, ...more }),
  };
}

export async function buildRequests(
  w: World,
  caller: Caller,
  { route, fields }: RouteFields,
): Promise<Ready[]> {
  const row: RequestRow = REQUESTS[route.opId] ?? {};
  const params: Record<string, string> = {};
  const build = buildOf(w, caller, params);
  const { parent } = build;
  Object.assign(params, await row.params?.(build));
  for (const field of fields.filter((f) => f.in === "path")) {
    const kind = itemOf(route, field);
    if (!(field.name in params))
      params[field.name] = await pathValue(w, caller, route, kind, build);
    if (kind === "agent") parent.agentId = params[field.name];
    if (kind === "room") parent.roomId = params[field.name];
    if (kind === "schedule") parent.cronjobId = params[field.name];
    if (kind === "run") parent.runId = params[field.name];
    if (kind === "ask") parent.askId = params[field.name];
  }
  const bodies = row.bodies ?? (row.body ? [row.body] : [() => undefined]);
  const queries = row.queries ?? (row.query ? [row.query] : [() => ({})]);
  const variantOf = <T>(one: T | Variant<T>): Variant<T> =>
    typeof one === "object" && one !== null && "build" in one
      ? one
      : { build: one as T };
  const out: Ready[] = [];
  for (const body of bodies)
    for (const query of queries) {
      const variant = variantOf(body);
      const asked = variantOf(query);
      const own = { ...params, ...(await variant.params?.(build)) };
      out.push({
        params: own,
        query: await asked.build(build),
        body: await variant.build(build),
        kinds: { ...asked.kinds, ...variant.kinds },
        own: { ...asked.own, ...variant.own },
        provenBy: { ...asked.provenBy, ...variant.provenBy },
      });
    }
  return out;
}

async function pathValue(
  w: World,
  caller: Caller,
  route: RouteDef,
  kind: Kind | null,
  build: Build,
): Promise<string> {
  const { self } = caller;
  if (kind === null) return "walk-none";
  if (kind === "agent" && self.agentId) return self.agentId;
  if (kind === "app" && self.appName) return self.appName;
  if (kind === "schedule" && self.cronjobId) return self.cronjobId;
  if (kind === "run" && self.runId) return self.runId;
  if (kind === "room") return w.bob.room;
  if (kind === "member" && route.path.includes("/chat")) return w.owner.name;
  return build.make(kind);
}

// Whether each caller still has its agent, its stop, its app and its run.
export function intact(w: World, callers: Caller[]): boolean {
  const agents = w.srv.agentManager.getAllAgents();
  return callers.every(({ name, self }) => {
    const agent = agents.find((a) => a.id === self.agentId);
    if (self.agentId)
      return (
        agent !== undefined &&
        w.srv.guardDeps.agentManagerUserId(agent.id) === w.bob.userId &&
        agent.roomId === w.bob.room &&
        !!agent.privileged === (name === "privileged agent")
      );
    if (self.appName)
      return (
        appRegistry.get(self.appName)?.createdByAgentId === self.ownerAgentId
      );
    if (self.runId)
      return w.srv.cronjobManager.findRun(self.cronjobId!, self.runId) !== null;
    return true;
  });
}

export function pathOf(route: RouteDef, ready: Ready): string {
  const path = route.path.replace(/:(\w+)/g, (_, name) =>
    encodeURIComponent(ready.params[name]),
  );
  const query = new URLSearchParams(ready.query).toString();
  return query ? `${path}?${query}` : path;
}

export function admits(
  w: World,
  caller: Caller,
  route: RouteDef,
  ready: Ready,
): boolean {
  return (
    authorizeRoute(
      route,
      caller.identity(),
      ready.params,
      ready.body,
      w.srv.guardDeps,
    ) === null
  );
}

// `ready` with one field's value replaced. In a list the good value stays
// beside the bad one.
export function withField(
  ready: Ready,
  field: RequestField,
  value: string,
): Ready {
  const next = structuredCloneRequest(ready);
  if (field.in === "path") next.params[field.name] = value;
  else if (field.in === "query") {
    const old = next.query[field.name];
    next.query[field.name] = field.name === "ids" ? `${old},${value}` : value;
  } else setAt(next.body, field.name.split("."), value);
  return next;
}
const structuredCloneRequest = (r: Ready): Ready => ({
  ...r,
  params: { ...r.params },
  query: { ...r.query },
  body: r.body instanceof FormData ? r.body : structuredClone(r.body),
});

export function hasField(ready: Ready, field: RequestField): boolean {
  if (field.in === "path") return field.name in ready.params;
  if (field.in === "query") return field.name in ready.query;
  let at: Json = ready.body;
  for (const part of field.name.split(".")) {
    const list = part.endsWith("[]");
    at = at?.[list ? part.slice(0, -2) : part];
    if (list !== Array.isArray(at)) return false;
    if (list) at = at[0];
  }
  return at !== undefined;
}

function setAt(body: Json, [part, ...rest]: string[], value: string): void {
  const list = part.endsWith("[]");
  const key = list ? part.slice(0, -2) : part;
  if (list) {
    if (rest.length === 0) body[key].push(value);
    else {
      const copy = structuredClone(body[key][0]);
      setAt(copy, rest, value);
      body[key].push(copy);
    }
    return;
  }
  if (rest.length === 0) body[key] = value;
  else setAt(body[key], rest, value);
}

// What a request read of its body, form, query and headers, by name. A name
// that the route does not declare is in `undeclared`. A handler that copies a
// part of the body (a spread, Object.entries, JSON.stringify) reads the copy
// unseen: the part is in `copies`.
export class Reads {
  // The headers a handler may read: none holds an id.
  static readonly HEADERS = new Set([
    "accept",
    "authorization",
    "connection",
    "content-length",
    "content-type",
    "cookie",
    "host",
    "idempotency-key",
    "if-none-match",
    "origin",
    "range",
    "sec-fetch-site",
    "user-agent",
  ]);
  names = new Set<string>();
  undeclared = new Set<string>();
  copies = new Set<string>();
  // What the server logged as an error, for a red test's text.
  errors: string[] = [];
  #declared = new Set<string>();
  #open: string[] = [];
  #bodyText: string | null = null;
  #headers = new Set<string>();
  readonly #restore: (() => void)[] = [];

  constructor() {
    const parse = JSON.parse;
    JSON.parse = ((text: string, reviver?: never) => {
      const value: unknown = parse(text, reviver);
      return text === this.#bodyText ? this.#watch(value, "") : value;
    }) as typeof JSON.parse;
    this.#restore.push(() => {
      JSON.parse = parse;
    });
    const logError = console.error;
    console.error = (...args: unknown[]) => {
      if (this.#bodyText !== null)
        this.errors.push(args.map(String).join(" ").slice(0, 200));
      logError(...args);
    };
    this.#restore.push(() => {
      console.error = logError;
    });
    const spy = <T extends object, K extends keyof T & string>(
      proto: T,
      method: K,
      note: (self: T, name: string) => void,
    ) => {
      const old = proto[method] as (...args: unknown[]) => unknown;
      (proto as Record<string, unknown>)[method] = function (
        this: T,
        ...args: unknown[]
      ) {
        note(this, String(args[0]));
        return old.apply(this, args);
      };
      this.#restore.push(() => {
        (proto as Record<string, unknown>)[method] = old;
      });
    };
    for (const method of ["get", "getAll", "has"] as const) {
      spy(FormData.prototype, method, (_, name) => this.#note(name));
      spy(URLSearchParams.prototype, method, (_, name) => this.#note(name));
    }
    const headerGet = Headers.prototype.get;
    spy(Headers.prototype, "get", (self, name) => {
      if (this.#bodyText === null) return;
      if (headerGet.call(self, WALK_HEADER) === null) return;
      const key = name.toLowerCase();
      if (Reads.HEADERS.has(key) || key === WALK_HEADER) return;
      this.names.add(key);
      if (!this.#headers.has(key)) this.undeclared.add(`header ${name}`);
    });
  }

  // From here to stop(), what the request reads counts for this route.
  start(
    fields: readonly RequestField[],
    bodyText: string,
    headers: string[],
    also: string[],
  ) {
    this.names = new Set();
    this.undeclared = new Set();
    this.copies = new Set();
    this.errors = [];
    this.#bodyText = bodyText;
    this.#headers = new Set(headers.map((h) => h.toLowerCase()));
    this.#declared = new Set(also);
    this.#open = [];
    for (const field of fields) {
      if (field.in === "path") continue;
      if (field.type === "open") this.#open.push(field.name);
      const parts = field.name.split(".");
      parts.forEach((_, i) => {
        const at = parts.slice(0, i + 1).join(".");
        this.#declared.add(at);
        // The list or the record itself.
        this.#declared.add(at.replace(/(\[\]|\{key\}|\{\*\})+$/, ""));
      });
    }
  }
  stop() {
    this.#bodyText = null;
  }
  restore() {
    for (const undo of this.#restore.splice(0)) undo();
  }

  #note(name: string): void {
    if (this.#bodyText === null) return;
    this.names.add(name);
    if (
      this.#declared.has(name) ||
      this.#open.some((o) => o !== "" && name.startsWith(o))
    )
      return;
    this.undeclared.add(name);
  }

  #watch(value: unknown, at: string): unknown {
    if (typeof value !== "object" || value === null) return value;
    const list = Array.isArray(value);
    const record = this.#declared.has(`${at}{key}`);
    const noteKey = (key: string | symbol) => {
      if (typeof key === "symbol" || (list && !/^\d+$/.test(key))) return null;
      if (!list && !Object.hasOwn(value, key) && key in Object.prototype)
        return null;
      if (key === "toJSON" || key === "then") return null;
      const name = list
        ? `${at}[]`
        : record
          ? `${at}{*}`
          : at
            ? `${at}.${key}`
            : key;
      this.#note(name);
      return name;
    };
    // The keys of a record, or of a part of any shape, have no names to miss.
    const named = !list && !record && !this.#open.some((o) => at.startsWith(o));
    // A copy asks for the list of keys and then, key by key, for the
    // descriptor and the value. Object.keys asks for every descriptor first:
    // LAST_KEY, which the object does not have, ends its list. A rest
    // ({a, ...rest}) passes over the names it leaves out.
    let listing = false;
    let left = 0;
    let described: string | symbol | null = null;
    const copied = () => {
      if (named && this.#bodyText !== null) this.copies.add(at || "the body");
    };
    return new Proxy(value, {
      ownKeys: (target) => {
        listing = named;
        const keys = Reflect.ownKeys(target);
        left = keys.length;
        return named ? [...keys, LAST_KEY] : keys;
      },
      getOwnPropertyDescriptor: (target, key) => {
        if (key !== LAST_KEY) left--;
        else {
          if (listing && left > 0) copied();
          listing = false;
        }
        described = listing ? key : null;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      get: (target, key, self) => {
        if (key === "toJSON" || (described !== null && key === described))
          copied();
        described = null;
        const name = noteKey(key);
        const got: unknown = Reflect.get(target, key, self);
        return name === null ? got : this.#watch(got, name);
      },
      has: (target, key) => {
        noteKey(key);
        return Reflect.has(target, key);
      },
    });
  }
}
export const WALK_HEADER = "x-walk";
const LAST_KEY = "walk last key";

// Where Carol's item of the kind lies, from the folder of Bob's: a name that
// a plain join of folder and id would follow.
const TRAVERSALS: Partial<Record<Kind, (t: Theirs, w: World) => string>> = {
  session: (t) => `../${t.agent}/${t.session}`,
  agentFile: (t) => `../../${t.agent}/files/${t.agentFile}`,
  askFile: (t) => `../../${t.agent}/files/${t.agentFile}`,
  run: (t) => `../${t.schedule}/${t.run}`,
  roomFile: (t) => `../../${t.room}/files/${t.roomFile}`,
  dmFile: (t, w) =>
    `../../${[w.carol.userId, w.owner.userId].sort().join("-")}/files/${t.dmFile}`,
};

// The kinds whose item can be in a room that Bob reaches.
const CLOSED: Partial<Record<Kind, Kind>> = {
  app: "closedApp",
  webhook: "closedWebhook",
  schedule: "closedSchedule",
};

// Ids of no valid shape. A path segment of dots alone or with no text never
// reaches a route: the address parser takes it away.
function malformedIds(
  kind: Kind,
  field: RequestField,
  { theirs: t, w }: Office,
): string[] {
  const id = t[kind];
  const out = [
    TRAVERSALS[kind]?.(t, w) ?? `../${id}`,
    `x/../${id}`,
    `${id}\0`,
    "a".repeat(200),
  ];
  // A prefix of her value, where the field takes a prefix.
  if (/Prefix$/.test(field.name)) out.push(id.slice(0, 3));
  return field.in === "path" ? out : [...out, ".", "..", ""];
}

// What a refused request may still write: the books of the request itself.
const BOOKS = [/^office\.sqlite/, /^agent-reference/, /^usage-split/];

export interface Office {
  w: World;
  theirs: Theirs;
  state: State;
  reads: Reads;
  socket: TestSocket;
  carolSocket: TestSocket;
  // Carol's part of the state when the walk starts.
  before: string;
  callers: Caller[];
  close: () => Promise<void>;
}

export async function openOffice(): Promise<Office> {
  // A usage read starts Codex after its answer. In the process of a file that
  // made it the hook's writer, that start puts the hook in the state folder
  // during a later request.
  const hookWriter = codexHook.isHookWriter();
  codexHook.setHookWriter(false);
  const w = await openWorld();
  giveBots(w, w.bob);
  giveBots(w, w.carol);
  const theirs = await carolsItems(w);
  // Names and the lobby are every member's, not hers alone.
  const state = new State(
    { "": w.srv.stateRoot, "work/": w.srv.workDir },
    [
      MARK,
      ...Object.entries(theirs)
        .filter(
          ([kind]) =>
            ![
              "member",
              "stranger",
              "memberId",
              "strangerId",
              "lobbyMessage",
              "lobbyFile",
            ].includes(kind),
        )
        .map(([, id]) => id),
    ],
    w.bob.userId,
  );
  const socket = await w.srv.connectWs(w.bob.session);
  await socket.waitFor("full_state");
  const carolSocket = await w.srv.connectWs(w.carol.session);
  await carolSocket.waitFor("full_state");
  await quiet(w, 40);
  // Each of the names does lead to a file of hers.
  const files = [...state.files().keys()];
  for (const [kind, path] of Object.entries(TRAVERSALS)) {
    const end = path(theirs, w).replaceAll("../", "");
    if (!files.some((rel) => rel.includes(end)))
      throw new Error(`setup: no file of Carol's for the path of ${kind}`);
  }
  const reads = new Reads();
  return {
    w,
    theirs,
    state,
    reads,
    socket,
    carolSocket,
    before: state.herPart(),
    callers: [],
    close: async () => {
      reads.restore();
      await w.close();
      codexHook.setHookWriter(hookWriter);
    },
  };
}

// How far the engines and the app supervisor have come.
interface Mark {
  sent: number[];
  counts: string;
  apps: number;
}
const markOf = ({ backend, srv }: World): Mark => ({
  sent: backend.sessions.map((s) => s.sent.length),
  counts: [
    backend.oneShotCount,
    backend.forkCount,
    backend.listModelsCount,
    backend.lastForkTarget,
  ].join(),
  apps: srv.appSupervisor.calls.length,
});

// The engine and app supervisor calls since `mark`, as text.
function callsSince({ backend, srv }: World, mark: Mark): string[] {
  const out = backend.sessions.flatMap((s, i) => [
    ...(i < mark.sent.length
      ? []
      : [`session ${s.opts.agentId} ${s.sessionId} ${s.isResume}`]),
    ...s.sent
      .slice(mark.sent[i] ?? 0)
      .map((m) => `send ${m.text} ${JSON.stringify(m.attachments ?? [])}`),
  ]);
  const { counts } = markOf({ backend, srv } as World);
  if (counts !== mark.counts) out.push(`engine ${mark.counts} => ${counts}`);
  // `states` only reads.
  return out.concat(
    srv.appSupervisor.calls
      .slice(mark.apps)
      .filter((call) => !call.startsWith("states:")),
  );
}

// Waits until no engine call came for `looks` looks. A write that comes later
// still shows: each case compares with Carol's part at the start.
async function quiet(w: World, looks = 1): Promise<void> {
  let last = "";
  let same = 0;
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(2);
    const { sent, counts, apps } = markOf(w);
    const now = `${sent.length} ${sent.reduce((a, b) => a + b, 0)} ${counts} ${apps}`;
    same = now === last ? same + 1 : 0;
    if (same >= looks) return;
    last = now;
  }
}

// Whether each record of `part` is in `now`, which may have more.
function holds(now: string, part: string): boolean {
  const lines = new Set(now.split("\n"));
  return part.split("\n").every((line) => lines.has(line));
}

// The first record that only one of two parts has, for a red test's text.
function firstChange(before: string, after: string): string {
  const old = new Set(before.split("\n"));
  const now = new Set(after.split("\n"));
  const gone = [...old].find((line) => !now.has(line));
  const come = [...now].find((line) => !old.has(line));
  return `${gone?.slice(0, 300) ?? ""} => ${come?.slice(0, 300) ?? ""}`;
}

const isIn = (
  allowed: Answer | undefined,
  status: number,
  caller: Caller,
): allowed is Answer =>
  allowed !== undefined &&
  [allowed.status].flat().includes(status) &&
  (allowed.callers?.includes(caller.name) ?? true);

export interface RouteResult {
  problems: string[];
  // The callers that pass the route's permission check.
  admitted: CallerName[];
  // The rows of REQUESTS that a request used: "theirs id", "own agent".
  used: Set<string>;
}

// A refusal as a page reads it: its status and its code.
function codeOf(status: number, text: string): string {
  try {
    return `${status} ${JSON.parse(text).error?.code}`;
  } catch {
    return String(status);
  }
}

let requests = 0;

export async function walkRoute(
  o: Office,
  row: RouteFields,
): Promise<RouteResult> {
  const { w, theirs, state, reads } = o;
  const { route, fields } = row;
  const spec: RequestRow = REQUESTS[route.opId] ?? {};
  const headers = HEADERS[route.opId] ?? {};
  const problems: string[] = [];
  const used = new Set<string>();
  const admitted: CallerName[] = [];
  const ids = fields.filter((f) => f.type !== "closed" && itemOf(route, f));
  if (spec.skip) {
    if (ids.length > 0) problems.push("a route with an id is not skipped");
    return { problems, admitted: ["session"], used };
  }
  const covered = new Set<string>();
  if (o.callers.length === 0 || !intact(w, o.callers))
    o.callers = await callersOf(w, w.bob);

  const send = async (
    caller: Caller,
    ready: Ready,
    header: Record<string, string>,
  ) => {
    requests++;
    // White space of this request alone: the recorder knows its body by it.
    const text =
      ready.body === undefined || ready.body instanceof FormData
        ? ""
        : `${JSON.stringify(ready.body)}${" ".repeat(requests % 997)}\n`;
    const { session, ...auth } = caller.auth;
    reads.start(
      fields,
      text || `no body ${requests}`,
      Object.keys(headers),
      Object.keys(spec.alsoReads ?? {}),
    );
    const res = await w.srv.http(pathOf(route, ready), {
      method: route.method,
      headers: {
        ...auth,
        ...header,
        [WALK_HEADER]: String(requests),
        ...(text ? { "Content-Type": "application/json" } : {}),
      },
      redirect: "manual",
      ...(session ? { rawSessionId: session } : {}),
      body: ready.body instanceof FormData ? ready.body : text || undefined,
    });
    const answer = { status: res.status, text: await res.text() };
    reads.stop();
    for (const name of reads.undeclared)
      problems.push(`reads "${name}", which its row does not declare`);
    if (answer.status >= 500 && reads.errors.length > 0)
      problems.push(`answered ${answer.status}: ${reads.errors.join("; ")}`);
    for (const part of reads.copies) {
      if (part in (spec.copies ?? {})) used.add(`copies ${part}`);
      else
        problems.push(
          `copies ${part}: the names it reads of the copy are not seen`,
        );
    }
    return answer;
  };

  // A refused request may still call an engine or an app after its answer.
  let refusal: { at: string; mark: Mark } | null = null;
  const late = () => {
    if (!refusal) return;
    const calls = callsSince(w, refusal.mark);
    if (calls.length > 0)
      problems.push(
        `${refusal.at}: refused, and then reached an engine or an app: ${calls.join("; ").slice(0, 200)}`,
      );
    refusal = null;
  };

  // One request that must not reach Carol's item: its answer and its effects.
  const refused = async (
    caller: Caller,
    what: string,
    ready: Ready,
    value: string,
    usual: (status: number) => boolean,
    unusual: Answer | readonly Answer[] | undefined,
    row: string,
    header: Record<string, string>,
  ): Promise<string> => {
    late();
    const files = state.files();
    const engine = markOf(w);
    const frames = o.socket.messages.length;
    const at = `${caller.name}, ${what}`;
    const { status, text } = await send(caller, ready, header);
    const allowed = [unusual ?? []]
      .flat()
      .find((answer: Answer) => isIn(answer, status, caller));
    if (allowed) used.add(row);
    else if (!usual(status))
      problems.push(`${at}: answered ${status} ${text.slice(0, 160)}`);
    if (text.includes(MARK) && !allowed?.shows)
      problems.push(`${at}: the answer holds Carol's text`);
    if (status < 400) await quiet(w);
    else await Bun.sleep(0);
    const after = state.files();
    // An unchanged file is the same string, so this is cheap.
    const changed = [...after].filter(([rel, now]) => files.get(rel) !== now);
    const hers = state.herPart(after);
    if (allowed?.changes || (allowed?.keeps && holds(hers, o.before)))
      o.before = hers;
    if (hers !== o.before) {
      problems.push(
        `${at}: Carol's part of the state changed: ${firstChange(o.before, hers)}`,
      );
      o.before = hers;
    }
    for (const needle of [MARK, value]) {
      if (needle.length < 4 || (needle === value && allowed?.keeps)) continue;
      const json = JSON.stringify(needle).slice(1, -1);
      const took = changed.some(
        ([rel, now]) =>
          !state.isHers(rel) &&
          now.split(json).length > (files.get(rel) ?? "").split(json).length,
      );
      if (took)
        problems.push(
          `${at}: a file of the office took "${needle.slice(0, 40)}"`,
        );
    }
    const added = callsSince(w, engine);
    if (status >= 400) {
      const made = [...after.keys()].filter(
        (rel) => !files.has(rel) && !BOOKS.some((b) => b.test(rel)),
      );
      if (made.length > 0)
        problems.push(`${at}: refused, and made ${made.join(", ")}`);
      if (added.length > 0)
        problems.push(
          `${at}: refused, and reached an engine or an app: ${added.join("; ").slice(0, 200)}`,
        );
    }
    if (added.some((line) => line.includes(MARK)))
      problems.push(`${at}: an engine or an app got Carol's text`);
    if (
      status < 400 &&
      value.length >= 4 &&
      !allowed?.keeps &&
      added.some((line) => line.includes(value))
    )
      problems.push(`${at}: an engine or an app got the id`);
    const seen = JSON.stringify(o.socket.messages.slice(frames));
    if (seen.includes(MARK) && !allowed?.shows)
      problems.push(`${at}: Bob's page got Carol's text`);
    if (status >= 400) refusal = { at, mark: markOf(w) };
    return codeOf(status, text);
  };

  // By request and field: whether, for some caller, Bob's own items get an
  // answer that the id of Carol's does not.
  const proven = new Map<string, { proven: boolean; test?: string }>();
  let malformedDone = false;
  const ownSeen = new Set<string>();
  for (const caller of o.callers) {
    if (spec.reopen && caller.name !== "session") continue;
    let built: Ready[];
    try {
      built = await buildRequests(w, caller, row);
    } catch (error) {
      // A caller of the wrong kind cannot have the items of the route.
      if (!mayCall(route, caller)) continue;
      throw error;
    }
    let passes = false;
    for (const [nth, ready] of built.entries()) {
      if (!admits(w, caller, route, ready)) continue;
      passes = true;
      const own: Record<string, string> = {};
      for (const [name, make] of Object.entries(headers))
        own[name] = make.own(o);
      await quiet(w);
      const answers = new Map<string, string>();
      for (const field of ids) {
        if (!hasField(ready, field)) continue;
        const named = ready.kinds?.[field.name];
        if (named === null) continue;
        const kind = named ?? itemOf(route, field)!;
        covered.add(field.name);
        answers.set(
          field.name,
          await refused(
            caller,
            `${field.name} of Carol`,
            withField(ready, field, theirs[kind]),
            theirs[kind],
            (s) => s === 403 || s === 404,
            spec.theirs?.[field.name],
            `theirs ${field.name}`,
            own,
          ),
        );
        // Her item in a room that Bob does not reach: no rule shows it.
        const closed = CLOSED[kind];
        if (closed)
          answers.set(
            field.name,
            await refused(
              caller,
              `${field.name} of Carol in her own room`,
              withField(ready, field, theirs[closed]),
              theirs[closed],
              (s) => s === 403 || s === 404,
              // A refusal of the item that he sees is one of this item too.
              [spec.theirs?.[field.name] ?? []]
                .flat()
                .filter((answer: Answer) =>
                  [answer.status].flat().every((status) => status >= 400),
                ),
              `theirs ${field.name}`,
              own,
            ),
          );
        if (malformedDone) continue;
        for (const value of malformedIds(kind, field, o)) {
          // An empty id that means "none".
          if (value === "" && spec.blank?.includes(field.name)) continue;
          await refused(
            caller,
            `${field.name} = ${JSON.stringify(value.slice(0, 60))}`,
            withField(ready, field, value),
            value,
            (s) => s >= 400 && s < 500,
            spec.malformed?.[field.name],
            `malformed ${field.name}`,
            own,
          );
        }
      }
      // Both the item and its parent are Carol's.
      const inPath = ids.filter((f) => f.in === "path");
      if (inPath.length > 1) {
        const all = inPath.reduce(
          (r, f) => withField(r, f, theirs[itemOf(route, f)!]),
          ready,
        );
        await refused(
          caller,
          "every path id of Carol",
          all,
          "",
          (s) => s === 403 || s === 404,
          spec.theirs?.["every path id"],
          "theirs every path id",
          own,
        );
      }
      for (const [name, make] of Object.entries(headers))
        await refused(
          caller,
          `header ${name} of Carol`,
          ready,
          "",
          (s) => s === 403 || s === 404 || s === 409,
          undefined,
          "",
          { ...own, [name]: make.theirs(o) },
        );

      await quiet(w);
      late();
      const { status, text } = await send(caller, ready, own);
      const mine = status < 300 ? null : codeOf(status, text);
      for (const [name, hers] of answers) {
        const key = `${name}, request ${nth + 1}`;
        proven.set(key, {
          proven: (proven.get(key)?.proven ?? false) || mine !== hers,
          test: ready.provenBy?.[name] ?? spec.provenBy?.[name],
        });
      }
      const exception =
        ready.own?.[caller.name] ??
        ready.own?.any ??
        spec.own?.[caller.name] ??
        spec.own?.any;
      if (status >= 200 && status < 300) {
        // 2xx: every id field is there with an item of Bob's.
      } else if (isIn(exception, status, caller)) {
        if (exception === spec.own?.[caller.name]) ownSeen.add(caller.name);
        if (exception === spec.own?.any) ownSeen.add("any");
      } else if (ids.length === 0) {
        // No id to prove: any answer but a server fault.
        if (status >= 500 && status !== 502)
          problems.push(
            `${caller.name}: answered ${status} ${text.slice(0, 200)}`,
          );
      } else
        problems.push(
          `${caller.name}, Bob's own items: answered ${status} ${text.slice(0, 200)}`,
        );
      await quiet(w);
      if (state.herPart() !== o.before) {
        const now = state.herPart();
        problems.push(
          `${caller.name}, Bob's own items: Carol's part changed: ${firstChange(o.before, now)}`,
        );
        o.before = now;
      }
    }
    if (passes) {
      admitted.push(caller.name);
      malformedDone = true;
      for (const { fields: shut, body } of spec.closed ?? []) {
        const ready = {
          ...built[0],
          body: await body(buildOf(w, caller, built[0].params)),
        };
        await quiet(w);
        await refused(
          caller,
          shut.join(", "),
          ready,
          "",
          (s) => s >= 400 && s < 500,
          undefined,
          "",
          {},
        );
        await quiet(w);
        late();
        for (const name of shut) covered.add(name);
      }
      // One caller shows what a route with no id reads.
      if (ids.length === 0) break;
    }
  }
  for (const name of ownSeen) used.add(`own ${name}`);
  for (const [key, { proven: seen, test }] of proven) {
    if (seen && test)
      problems.push(`${key}: the walk proves it, provenBy is not needed`);
    if (!seen && !test)
      problems.push(
        `${key}: Bob's own item gets the same answer as Carol's: name the test that sends a foreign id (provenBy)`,
      );
  }
  if (admitted.length > 0)
    for (const field of ids)
      if (!covered.has(field.name))
        problems.push(`no request of the row holds "${field.name}"`);
  const ended = await clearBob(w, o.callers);
  if (ended.length > 0) {
    // Each request reads the whole state folder, so the logs of ended agents
    // go. Some name an item of Carol's: her part is taken again without them.
    const now = state.herPart();
    if (now !== o.before)
      problems.push(
        `after the last request: Carol's part of the state changed: ${firstChange(o.before, now)}`,
      );
    for (const dir of ended) rmSync(dir, { recursive: true, force: true });
    o.before = state.herPart();
  }
  if (spec.reopen) {
    const next = await reopen(o);
    Object.assign(o, next);
  }
  return { problems: [...new Set(problems)], admitted, used };
}

async function reopen(o: Office): Promise<Office> {
  await o.close();
  return openOffice();
}

// Whether the route's row lets a caller of this kind in at all.
function mayCall(route: RouteDef, caller: Caller): boolean {
  if (route.auth.kind === "public") return false;
  // The guard reads the caller's kind alone.
  if (route.auth.guard === "appScope") return caller.name === "app";
  if (route.auth.kind !== "capability") return true;
  const held = caller.identity().capabilities as readonly string[];
  return [route.auth.requiredCapability].flat().some((c) => held.includes(c));
}

// The rows of a REQUESTS entry that no request used.
export function staleRows(route: RouteDef, result: RouteResult): string[] {
  const { theirs, malformed, own, copies } = REQUESTS[route.opId] ?? {};
  const rows = [
    ...Object.keys(theirs ?? {}).map((name) => `theirs ${name}`),
    ...Object.keys(malformed ?? {}).map((name) => `malformed ${name}`),
    ...Object.keys(own ?? {}).map((name) => `own ${name}`),
    ...Object.keys(copies ?? {}).map((name) => `copies ${name}`),
  ];
  return rows.filter((row) => !result.used.has(row));
}

// What came after the last case: a write or a call that no case waited for.
export async function lateChanges(o: Office): Promise<string[]> {
  await quiet(o.w, 40);
  const now = o.state.herPart();
  return now === o.before
    ? []
    : [`Carol's part of the state changed: ${firstChange(o.before, now)}`];
}

// The tests of one group of routes: one per route, in one office.
export function walkRoutes(belongs: (group: string) => boolean): void {
  const rows = ALL_ROUTES.filter(
    (route) =>
      route.auth.kind !== "public" && belongs(route.opId.split(".")[0]),
  );
  let office: Office;
  let fields: Map<string, RouteFields>;
  beforeAll(async () => {
    fields = new Map(readRouteFields().map((row) => [row.route.opId, row]));
    office = await openOffice();
  }, 120_000);
  afterAll(() => office?.close());

  it.each(rows.map((route) => [route.opId, route] as const))(
    "%s",
    async (opId, route) => {
      const result = await walkRoute(office, fields.get(opId)!);
      expect({
        problems: result.problems,
        stale: result.admitted.length > 0 ? staleRows(route, result) : [],
        ownerOnly: result.admitted.length === 0,
      }).toEqual({
        problems: [],
        stale: [],
        ownerOnly: OWNER_ONLY.includes(opId),
      });
    },
    120_000,
  );

  it("nothing of Carol's changed after the last request", async () => {
    expect(await lateChanges(office)).toEqual([]);
  });
}
