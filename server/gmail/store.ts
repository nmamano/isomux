// A member's Gmail files, in STATE_ROOT/gmail/<userId>/:
//   account.json  - the member's Google key and the sign-in (a credential
//                   store: server/credential-store-paths.ts, not in backups)
//   routes.json   - which emails go to which agent
//   position.json - how far the checks got
//   sent.json     - the asks whose reply went out
// Files are 0600 and written atomically. A file that does not parse reads as
// empty, never as a crash.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "fs";
import { join } from "path";
import {
  GMAIL_TABS,
  type GmailDeadReason,
  type GmailHeldBack,
  type GmailKeyType,
  type GmailMatch,
  type GmailRoute,
} from "../../shared/gmail.ts";
import { writeSyncedFileSync } from "../persistence/base.ts";
import type { IdRing } from "../whatsapp/routes-store.ts";
import type { TabsInPrimary } from "./search.ts";

export interface StoredGmailAccount {
  clientId: string;
  clientSecret: string;
  keyType: GmailKeyType;
  refreshToken: string;
  connectedAt: number;
  address?: string;
  // What Google gave with the sign-in. Absent: reading only.
  scopes?: string[];
}

// Times are epoch ms, by Google's clock where a check compares them.
export interface GmailPosition {
  // The moment of the connection. No search reaches behind it.
  startAt: number;
  // The start of the last check whose pages were all read and all its new
  // emails handled; at first startAt.
  goodAt: number;
  // The ids seen in the window that the next search reaches back to, with and
  // without a route.
  known: { id: string; receivedAt: number }[];
  // The newest email seen, kept when `known` is empty: another key is of the
  // same mailbox when it finds this one.
  newestId?: string;
  tabs: { at: number; inPrimary: TabsInPrimary };
  // day: YYYY-MM-DD. requests counts Google's day (Pacific time), others the
  // office's.
  requests: { day: string; count: number };
  others: { day: string; count: number };
  labelsAt?: number;
  lastCheckAt?: number;
  lastEmailAt?: number;
  heldBack?: GmailHeldBack;
  // Google ended the sign-in: no check runs until the member signs in again.
  dead?: { reason: GmailDeadReason; since: number };
}

const ACCOUNT_FILE = "account.json";
const ROUTES_FILE = "routes.json";
const POSITION_FILE = "position.json";
const SENT_FILE = "sent.json";
const GMAIL_SENT_MAX = 500;

const gmailRoot = (stateRoot: string) => join(stateRoot, "gmail");

// A user id names a directory: refuse anything that could leave the root.
export function gmailMemberDir(stateRoot: string, userId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId))
    throw new Error("invalid user id for a Gmail directory");
  return join(gmailRoot(stateRoot), userId);
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

function read(stateRoot: string, userId: string, file: string): unknown {
  try {
    return JSON.parse(
      readFileSync(join(gmailMemberDir(stateRoot, userId), file), "utf8"),
    ) as unknown;
  } catch {
    return null;
  }
}

function write(
  stateRoot: string,
  userId: string,
  file: string,
  value: unknown,
): void {
  const dir = gmailMemberDir(stateRoot, userId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, file);
  const tmp = `${path}.${process.pid}.tmp`;
  writeSyncedFileSync(tmp, JSON.stringify(value, null, 2), 0o600);
  renameSync(tmp, path);
}

export function readAccount(
  stateRoot: string,
  userId: string,
): StoredGmailAccount | null {
  const raw = read(stateRoot, userId, ACCOUNT_FILE);
  if (
    !isObject(raw) ||
    typeof raw.clientId !== "string" ||
    typeof raw.clientSecret !== "string" ||
    typeof raw.refreshToken !== "string" ||
    (raw.keyType !== "web" && raw.keyType !== "desktop")
  )
    return null;
  return {
    clientId: raw.clientId,
    clientSecret: raw.clientSecret,
    keyType: raw.keyType,
    refreshToken: raw.refreshToken,
    connectedAt: isTime(raw.connectedAt) ? raw.connectedAt : 0,
    ...(typeof raw.address === "string" ? { address: raw.address } : {}),
    ...(Array.isArray(raw.scopes)
      ? { scopes: raw.scopes.filter((s) => typeof s === "string") }
      : {}),
  };
}

export function writeAccount(
  stateRoot: string,
  userId: string,
  account: StoredGmailAccount,
): void {
  write(stateRoot, userId, ACCOUNT_FILE, account);
}

function isMatch(v: unknown): v is GmailMatch {
  if (!isObject(v)) return false;
  if (v.kind === "sender") return typeof v.value === "string";
  if (v.kind === "label")
    return typeof v.labelId === "string" && typeof v.name === "string";
  return v.kind === "tab" && GMAIL_TABS.some((tab) => tab === v.tab);
}

export function readGmailRoutes(
  stateRoot: string,
  userId: string,
): GmailRoute[] {
  const raw = read(stateRoot, userId, ROUTES_FILE);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is GmailRoute =>
      isObject(r) &&
      typeof r.id === "string" &&
      typeof r.name === "string" &&
      typeof r.agentId === "string" &&
      isMatch(r.match),
  );
}

export function writeGmailRoutes(
  stateRoot: string,
  userId: string,
  routes: readonly GmailRoute[],
): void {
  write(stateRoot, userId, ROUTES_FILE, routes);
}

export function readPosition(
  stateRoot: string,
  userId: string,
): GmailPosition | null {
  const raw = read(stateRoot, userId, POSITION_FILE);
  return isObject(raw) &&
    isTime(raw.startAt) &&
    isTime(raw.goodAt) &&
    Array.isArray(raw.known) &&
    isObject(raw.tabs) &&
    isObject(raw.requests) &&
    isObject(raw.others)
    ? (raw as unknown as GmailPosition)
    : null;
}

export function writePosition(
  stateRoot: string,
  userId: string,
  position: GmailPosition,
): void {
  write(stateRoot, userId, POSITION_FILE, position);
}

// The asks whose reply went out: the last GMAIL_SENT_MAX ids. An add after a
// disconnect throws: the member's folder is gone, and stays so.
export function openGmailSentRing(stateRoot: string, userId: string): IdRing {
  const raw = read(stateRoot, userId, SENT_FILE);
  const ids = Array.isArray(raw)
    ? raw.filter((id): id is string => typeof id === "string")
    : [];
  return {
    has: (id) => ids.includes(id),
    add(id) {
      if (ids.includes(id)) return;
      if (!existsSync(join(gmailMemberDir(stateRoot, userId), ACCOUNT_FILE)))
        throw new Error("no Gmail mailbox");
      ids.push(id);
      ids.splice(0, ids.length - GMAIL_SENT_MAX);
      write(stateRoot, userId, SENT_FILE, ids);
    },
  };
}

// Deletes the member's folder.
export function removeGmailMember(stateRoot: string, userId: string): void {
  rmSync(gmailMemberDir(stateRoot, userId), { recursive: true, force: true });
}

// The members with an account.
export function listGmailMembers(stateRoot: string): string[] {
  const root = gmailRoot(stateRoot);
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => existsSync(join(root, name, ACCOUNT_FILE)));
  } catch {
    return [];
  }
}
