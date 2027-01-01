// The names of what a copy of the office leaves out (task 63490736), so the
// new office can ask for each one again. The old office reads them from its
// live stores while it serves the copy, and sends them in the manifest's
// ready answer. Names and shapes only: never a value, a token, or the path or
// the query of an MCP server's address, which can hold one.

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { CopyMcpServer, CopyOwner } from "../shared/office-copy.ts";
import { errMessage } from "../shared/errors.ts";
import { readBots, readDiscordRoutes } from "./discord/store.ts";
import { readAccount, readGmailRoutes } from "./gmail/store.ts";
import { holdsClaudeSignIn } from "./backends/claude/credentials-file.ts";
import { OPENCODE_V2_DATABASE } from "./backends/opencode/config-layers.ts";
import { createMcpServerSources } from "./mcp-servers.ts";
import { OPENCODE_SIGN_IN_TABLES } from "./opencode-backup-clean.ts";
import { parseDotenv } from "./persistence.ts";
import { readSecretShape, type SecretShape } from "./secret-store.ts";
import { readBot, readRoutes as readTelegramRoutes } from "./telegram/store.ts";
import { readRoutes as readWhatsAppRoutes } from "./whatsapp/routes-store.ts";
import { readLink } from "./whatsapp/store.ts";

/** The most JSON bytes of a setup: it goes in an answer of at most 1 MB. */
export const COPY_SETUP_MAX_BYTES = 700 * 1024;

export interface CopyBot {
  userId: string;
  app: "discord" | "telegram" | "whatsapp" | "gmail";
  name: string;
  routes: { place: string; agentId: string }[];
}

export interface CopySetup {
  version: 1;
  /** The owner who made the code. */
  madeBy: string | null;
  secrets: { owner: CopyOwner; shapes: SecretShape[] }[];
  variables: { owner: CopyOwner; names: string[] }[];
  mcpServers: { owner: CopyOwner; servers: CopyMcpServer[] }[];
  /** The model providers with a sign-in or a key, by the provider's id. */
  providers: { owner: CopyOwner; ids: string[] }[];
  /** Each connected bot or WhatsApp link, and its routes in words. */
  bots: CopyBot[];
  mail: boolean;
  companySignIn: boolean;
  /** Members with a Discord webhook for pages. */
  pagerWebhooks: string[];
  apiTokens: { userId: string; names: string[] }[];
  browsers: { userId: string; names: string[] }[];
  computers: { userId: string; names: string[] }[];
  /** Lists the size limit cut, by field name. */
  cut: string[];
}

/** What the ready answer of a copy's manifest says beside its files. */
export interface CopyFacts {
  setup: CopySetup;
  /** The OpenCode databases that the backup run could not clean. */
  openCodeSkipped: string[];
}

const OFFICE: CopyOwner = { kind: "office" };
const SAFE_USER_ID = /^[A-Za-z0-9_-]+$/;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const isUserId = (v: unknown): v is string => isText(v) && SAFE_USER_ID.test(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// A JSON file of the state root; {} when there is none.
function jsonObject(stateRoot: string, rel: string): Json {
  const path = join(stateRoot, rel);
  if (!existsSync(path)) return {};
  const v: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isObject(v)) throw new Error(`${rel} is not a JSON object`);
  return v;
}

/** Reads the names from the state root of the live office. A store that
 *  cannot be read is left out and logged, never guessed. */
export function collectCopySetup(input: {
  stateRoot: string;
  madeBy: string | null;
  /** The providers that the office itself is signed in to. Its Claude sign-in
   *  is outside the state root. */
  officeSignIns?: () => string[];
}): CopySetup {
  const { stateRoot } = input;
  const at = (...parts: string[]) => join(stateRoot, ...parts);
  // One store, or what to use when it cannot be read.
  const read = <T>(what: string, fn: () => T, none: T): T => {
    try {
      return fn();
    } catch (err) {
      console.error(
        `[move] the copy does not name the ${what}: ${errMessage(err)}`,
      );
      return none;
    }
  };
  const json = (rel: string) => jsonObject(stateRoot, rel);
  const names = (rel: string): string[] =>
    existsSync(at(rel)) ? readdirSync(at(rel)).sort() : [];
  // The member ids of the files `<rel>/<userId><end>`.
  const usersIn = (rel: string, end = ""): string[] =>
    names(rel)
      .filter((name) => name.endsWith(end))
      .map((name) => name.slice(0, name.length - end.length))
      .filter(isUserId);

  const { servers, secrets } = createMcpServerSources(stateRoot);
  const setup: CopySetup = {
    version: 1,
    madeBy: input.madeBy,
    secrets: [],
    variables: [],
    mcpServers: [],
    providers: [],
    bots: [],
    mail: existsSync(at("mail", "settings.json")),
    companySignIn: read(
      "company sign-in",
      () => isObject(json("company-sign-in/settings.json").live),
      false,
    ),
    pagerWebhooks: read(
      "pager webhooks",
      () =>
        Object.entries(json("pager-settings.json"))
          .filter(([, s]) => isObject(s) && isText(s.webhookUrl))
          .map(([userId]) => userId)
          .filter(isUserId),
      [],
    ),
    apiTokens: read(
      "API tokens",
      () =>
        byUser(
          Object.values(json("api-tokens.json")).flatMap((t) =>
            isObject(t) && !(Number(t.expiresAt ?? Infinity) <= Date.now())
              ? [[t.userId, t.name]]
              : [],
          ),
        ),
      [],
    ),
    browsers: read(
      "browsers",
      () => pairedNames(json("browser-connections.json"), "browsers"),
      [],
    ),
    computers: read(
      "computers",
      () => pairedNames(json("computers.json"), "computers"),
      [],
    ),
    cut: [],
  };

  for (const owner of servers.scopes()) {
    const found = read(
      "MCP servers",
      () =>
        servers.list(owner).map((server): CopyMcpServer => {
          const oauth = servers.oauthOf(owner, server.name)?.oauth;
          return {
            name: server.name,
            origin: new URL(server.url).origin,
            secret: server.secret,
            ...(server.note !== null ? { note: server.note } : {}),
            ...(oauth
              ? {
                  oauth: oauth.pasted
                    ? {
                        ...(oauth.clientId ? { clientId: oauth.clientId } : {}),
                        ...(oauth.clientSecret
                          ? { clientSecret: oauth.clientSecret }
                          : {}),
                      }
                    : {},
                }
              : {}),
          };
        }),
      [],
    );
    if (found.length > 0) setup.mcpServers.push({ owner, servers: found });
  }
  for (const owner of secrets.scopes()) {
    // The secrets that an MCP sign-in wrote come back with the sign-in.
    const owned = read(
      "secrets of an MCP sign-in",
      () => servers.oauthOwnedSecrets(owner),
      [],
    );
    const shapes = read(
      "secrets",
      () => secrets.exportScopeShapes(owner, owned),
      [],
    );
    if (shapes.length > 0) setup.secrets.push({ owner, shapes });
  }

  const variables = (owner: CopyOwner, rel: string) => {
    const found = read(
      "variables",
      () =>
        existsSync(at(rel))
          ? Object.keys(parseDotenv(readFileSync(at(rel), "utf8"))).sort()
          : [],
      [],
    );
    if (found.length > 0) setup.variables.push({ owner, names: found });
  };
  variables(OFFICE, "office-env/office.env");
  for (const userId of read("variables", () => usersIn("user-env", ".env"), []))
    variables({ kind: "user", userId }, `user-env/${userId}.env`);

  setup.providers = read(
    "model providers",
    () => providersOf(stateRoot, input.officeSignIns?.() ?? []),
    [],
  );
  for (const userId of read("Discord bots", () => usersIn("discord"), [])) {
    const routes = readDiscordRoutes(stateRoot, userId);
    for (const bot of readBots(stateRoot, userId))
      setup.bots.push({
        userId,
        app: "discord",
        name: bot.name,
        routes: routes
          .filter((r) => r.botId === bot.id)
          .map((r) => ({ place: r.name, agentId: r.agentId })),
      });
  }
  for (const userId of read("Telegram bots", () => usersIn("telegram"), [])) {
    const bot = readBot(stateRoot, userId);
    if (bot)
      setup.bots.push({
        userId,
        app: "telegram",
        name: `${bot.name} (@${bot.username})`,
        routes: readTelegramRoutes(stateRoot, userId).map((r) => ({
          place: r.name,
          agentId: r.agentId,
        })),
      });
  }
  for (const userId of read("WhatsApp links", () => usersIn("whatsapp"), [])) {
    // The folder of the bridge package is no member.
    if (userId === "runtime") continue;
    const link = readLink(stateRoot, userId);
    if (link)
      setup.bots.push({
        userId,
        app: "whatsapp",
        name: link.phone,
        routes: readWhatsAppRoutes(stateRoot, userId).routes.map((r) => ({
          place: r.name,
          agentId: r.agentId,
        })),
      });
  }
  for (const userId of read("Gmail mailboxes", () => usersIn("gmail"), [])) {
    const account = readAccount(stateRoot, userId);
    if (account)
      setup.bots.push({
        userId,
        app: "gmail",
        // Empty when Google did not tell it: the row then says only "Gmail".
        name: account.address ?? "",
        routes: readGmailRoutes(stateRoot, userId).map((r) => ({
          place: r.name,
          agentId: r.agentId,
        })),
      });
  }
  return cutToSize(setup);
}

/** [userId, name] pairs as one row per member. */
function byUser(pairs: unknown[][]): { userId: string; names: string[] }[] {
  const rows = new Map<string, string[]>();
  for (const [userId, name] of pairs)
    if (isUserId(userId) && isText(name))
      rows.set(userId, [...(rows.get(userId) ?? []), name]);
  return [...rows].map(([userId, names]) => ({ userId, names }));
}

// browser-connections.json and computers.json: {members: {<userId>: {<key>:
// [{name}]}}}. The oldest browser file has the members at the top, with no
// names.
const pairedNames = (file: Json, key: string) =>
  byUser(
    Object.entries(isObject(file.members) ? file.members : {}).flatMap(
      ([userId, entry]) =>
        list(isObject(entry) ? entry[key] : null).flatMap((row) =>
          isObject(row) ? [[userId, row.name]] : [],
        ),
    ),
  );

/** The sign-ins and keys of the model providers in the state root, and the
 *  office's own sign-ins. */
function providersOf(
  stateRoot: string,
  officeSignIns: string[],
): CopySetup["providers"] {
  const ids = new Map<string, Set<string>>();
  const add = (userId: string | null, id: string) =>
    ids.set(userId ?? "", (ids.get(userId ?? "") ?? new Set()).add(id));
  const names = (...parts: string[]) => {
    const dir = join(stateRoot, ...parts);
    return existsSync(dir) ? readdirSync(dir).sort() : [];
  };
  for (const id of officeSignIns) add(null, id);
  for (const [dir, id, file] of [
    ["claude", "claude", ".key"],
    ["codex", "codex", ".key"],
    ["claude-cloud", "claude", ".json"],
  ]) {
    if (names("provider-keys", dir).includes(`office${file}`)) add(null, id);
    for (const name of names("provider-keys", dir, "users"))
      if (name.endsWith(file)) add(name.slice(0, -file.length), id);
  }
  for (const userId of names("provider-homes")) {
    const home = join(stateRoot, "provider-homes", userId);
    if (claudeSignedIn(join(home, "claude"))) add(userId, "claude");
    if (existsSync(join(home, "codex", "auth.json"))) add(userId, "codex");
  }
  for (const userId of [
    null,
    ...Object.keys(jsonObject(stateRoot, "users.json")),
  ])
    if (openCodeSignedIn(stateRoot, userId)) add(userId, "opencode");
  return [...ids]
    .filter(([userId]) => userId === "" || isUserId(userId))
    .map(([userId, found]) => ({
      owner: userId === "" ? OFFICE : { kind: "user" as const, userId },
      ids: [...found].sort(),
    }));
}

/** Whether a Claude config folder holds a sign-in, as the Model providers page
 *  reads it: a file that does not read counts. */
function claudeSignedIn(folder: string): boolean {
  const path = join(folder, ".credentials.json");
  if (!existsSync(path)) return false;
  try {
    return holdsClaudeSignIn(readFileSync(path, "utf8"));
  } catch {
    return true;
  }
}

// The tables of an OpenCode database that hold a provider sign-in.
const OPENCODE_ACCOUNTS = OPENCODE_SIGN_IN_TABLES.filter((table) =>
  ["credential", "account", "control_account"].includes(table),
);

/** Whether an OpenCode profile of this owner (null: agents with no member)
 *  holds a provider sign-in. The folder's name is openCodeProfilePaths'
 *  (backends/opencode/profile-paths.ts), of the owner's key and of its
 *  limited profile. */
function openCodeSignedIn(stateRoot: string, userId: string | null): boolean {
  const { pins } = jsonObject(stateRoot, "opencode/profile-keys.json");
  const pin = isObject(pins) ? pins[userId ?? ""] : null;
  const key = isText(pin) ? pin : userId ? `member:${userId}` : "unowned";
  return [key, `${key}\0below-standard`].some((name) => {
    const folder = createHash("sha256").update(name).digest("hex").slice(0, 16);
    const path = join(
      stateRoot,
      `opencode/profiles/${folder}/data/opencode/${OPENCODE_V2_DATABASE}`,
    );
    if (!existsSync(path)) return false;
    // As for Claude's file: one that does not read counts as a sign-in, and
    // it hides no other.
    try {
      const db = new Database(path, { readonly: true });
      try {
        const tables = new Set(
          db
            .query<{ name: string }, []>("SELECT name FROM sqlite_master")
            .all()
            .map((row) => row.name),
        );
        return OPENCODE_ACCOUNTS.some(
          (table) =>
            tables.has(table) &&
            db.query(`SELECT 1 FROM "${table}" LIMIT 1`).get() !== null,
        );
      } finally {
        db.close();
      }
    } catch (err) {
      console.error(
        `[move] an OpenCode database could not be read: ${errMessage(err)}`,
      );
      return true;
    }
  });
}

const LISTS = [
  "secrets",
  "variables",
  "mcpServers",
  "providers",
  "bots",
  "pagerWebhooks",
  "apiTokens",
  "browsers",
  "computers",
] as const;

const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/** Cuts the longest list from its end until the setup fits. */
function cutToSize(setup: CopySetup): CopySetup {
  while (jsonBytes(setup) > COPY_SETUP_MAX_BYTES) {
    const [field] = [...LISTS].sort(
      (a, b) => jsonBytes(setup[b]) - jsonBytes(setup[a]),
    );
    const groups: unknown[] = setup[field];
    if (!setup.cut.includes(field)) setup.cut.push(field);
    // Half of the last owner's names, then the owner.
    const last = groups.at(-1);
    const names = isObject(last)
      ? Object.values(last).find(
          (v): v is unknown[] => Array.isArray(v) && v.length > 1,
        )
      : undefined;
    if (names) names.length = Math.floor(names.length / 2);
    else groups.pop();
  }
  return setup;
}

// ---- The new office's side ----

const texts = (v: unknown): string[] => list(v).filter(isText);

function ownerOf(v: unknown): CopyOwner | null {
  if (!isObject(v)) return null;
  if (v.kind === "office") return OFFICE;
  return v.kind === "user" && isUserId(v.userId)
    ? { kind: "user", userId: v.userId }
    : null;
}

function mcpServerOf(v: unknown): CopyMcpServer | null {
  if (!isObject(v) || !isText(v.name) || !isText(v.origin)) return null;
  if (!URL.canParse(v.origin)) return null;
  const { origin, protocol } = new URL(v.origin);
  if (protocol !== "https:" && protocol !== "http:") return null;
  const { oauth } = v;
  return {
    name: v.name,
    origin,
    secret: isText(v.secret) ? v.secret : null,
    ...(isText(v.note) ? { note: v.note } : {}),
    ...(isObject(oauth)
      ? {
          oauth: {
            ...(isText(oauth.clientId) ? { clientId: oauth.clientId } : {}),
            ...(isText(oauth.clientSecret)
              ? { clientSecret: oauth.clientSecret }
              : {}),
          },
        }
      : {}),
  };
}

function botOf(v: unknown): CopyBot | null {
  if (!isObject(v) || !isUserId(v.userId) || !isText(v.name)) return null;
  const { app } = v;
  if (
    app !== "discord" &&
    app !== "telegram" &&
    app !== "whatsapp" &&
    app !== "gmail"
  )
    return null;
  return {
    userId: v.userId,
    app,
    name: v.name,
    routes: list(v.routes).flatMap((r) =>
      isObject(r) && isText(r.place) && isText(r.agentId)
        ? [{ place: r.place, agentId: r.agentId }]
        : [],
    ),
  };
}

/** The guard of the new office over the old office's answer: each part is its
 *  shape or left out. A user id that could leave a folder is dropped. */
export function readCopySetup(raw: unknown): CopySetup {
  const from = isObject(raw) ? raw : {};
  const some = <T>(v: unknown, read: (one: unknown) => T | null): T[] =>
    list(v).flatMap((one) => read(one) ?? []);
  // One group per owner, with what it holds; none for nothing.
  const owned = <T, G>(
    field: string,
    key: string,
    read: (one: unknown) => T | null,
    group: (owner: CopyOwner, found: T[]) => G,
  ): G[] =>
    some(from[field], (one) => {
      const owner = ownerOf(isObject(one) ? one.owner : null);
      const found = owner ? some((one as Json)[key], read) : [];
      return owner && found.length > 0 ? group(owner, found) : null;
    });
  const text = (v: unknown) => (isText(v) ? v : null);
  const members = (field: string) =>
    some(from[field], (one) => {
      if (!isObject(one) || !isUserId(one.userId)) return null;
      const names = texts(one.names);
      return names.length > 0 ? { userId: one.userId, names } : null;
    });
  return {
    version: 1,
    madeBy: isUserId(from.madeBy) ? from.madeBy : null,
    secrets: owned("secrets", "shapes", readSecretShape, (owner, shapes) => ({
      owner,
      shapes,
    })),
    variables: owned("variables", "names", text, (owner, names) => ({
      owner,
      names,
    })),
    mcpServers: owned(
      "mcpServers",
      "servers",
      mcpServerOf,
      (owner, servers) => ({
        owner,
        servers,
      }),
    ),
    providers: owned("providers", "ids", text, (owner, ids) => ({
      owner,
      ids,
    })),
    bots: some(from.bots, botOf),
    mail: from.mail === true,
    companySignIn: from.companySignIn === true,
    pagerWebhooks: texts(from.pagerWebhooks).filter(isUserId),
    apiTokens: members("apiTokens"),
    browsers: members("browsers"),
    computers: members("computers"),
    cut: texts(from.cut),
  };
}

/** The same guard over all that the ready answer says of a copy. */
export function readCopyFacts(raw: unknown): CopyFacts {
  const facts = isObject(raw) ? raw : {};
  return {
    setup: readCopySetup(facts.setup),
    openCodeSkipped: texts(facts.openCodeSkipped),
  };
}
