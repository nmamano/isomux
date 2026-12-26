// The members' company accounts: links.json, and the newest refresh token of
// each in refresh-tokens.json (out of backups). A member has at most one
// account, and an account belongs to at most one member. What a record means,
// and the order of the writes, is in rules.ts.
//
// Every function here is synchronous: the checks and the write of one step
// cannot interleave with another request. A sign-in writes first and changes
// the memory after; a check does the opposite.

import { createHash } from "crypto";
import { normalizeEmail } from "../../shared/member-email.ts";
import type { CompanyDamageWire } from "../../shared/contract-shapes.ts";
import type { InviteKind } from "../../shared/types.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import { listRemovedMembers } from "../removed-members.ts";
import { listUsers } from "../users.ts";
import { lowercaseKey } from "../../shared/identity.ts";
import {
  isJson,
  noteDamaged,
  readCompanyFile,
  writeCompanyFile,
  type CompanyFile,
  type Json,
} from "./files.ts";
import type { CompanyIdentity } from "./provider.ts";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import {
  afterDisconnect,
  afterExempt,
  afterGood,
  afterRefusal,
  afterSignIn,
  keepsNewToken,
  mayUse,
  standingOf,
  whoIs,
  type AccountRecord,
  type Standing,
  type StoredToken,
  type WayIn,
  type Who,
} from "./rules.ts";
import { companyRules, loadCompanySignIn } from "./settings.ts";

// The refusal that pauses the member, from its first answer to its end.
export interface CompanyPause {
  at: number;
  by: "provider" | "groups";
  // The provider's text, at most 300 characters.
  detail: string | null;
  // A card of the owners listed the member (owner-cards.ts).
  told: boolean;
}

export interface CompanyAccount extends AccountRecord {
  // As the provider named it at the last sign-in; for people only.
  email: string | null;
  connectedAt: number;
  // Only while refused.
  pause?: CompanyPause;
}

// A refresh token in the file. `endsAt`: when the provider ends the sign-in
// that gave it (provider.ts).
export interface KeptToken extends StoredToken {
  endsAt: number | null;
}

interface Records {
  members: Record<string, CompanyAccount>;
  // Hashes of the accounts whose removed member is gone for good.
  removedAccounts: string[];
}

let records: Records | null = null;
let tokens: Record<string, KeptToken> | null = null;
// What is in memory and not in the file (flushCompanyRecords).
const unsaved = { records: false, tokens: false };

// check.ts hears of each write that can change a standing.
let standingsMayChange: () => void = () => {};
export function onStandingsMayChange(cb: () => void): void {
  standingsMayChange = cb;
}

const text = (v: unknown): v is string | null =>
  v === null || typeof v === "string";
function isRecord(v: unknown): v is CompanyAccount & Json {
  return (
    isJson(v) &&
    text(v.account) &&
    text(v.issuer) &&
    text(v.email) &&
    Array.isArray(v.formerAccounts) &&
    v.formerAccounts.every((a) => typeof a === "string") &&
    typeof v.refused === "boolean" &&
    typeof v.exempt === "boolean" &&
    typeof v.lastGoodAt === "number" &&
    typeof v.connectedAt === "number" &&
    (v.pause === undefined || isPause(v.pause))
  );
}
const isPause = (v: unknown) =>
  isJson(v) &&
  typeof v.at === "number" &&
  (v.by === "provider" || v.by === "groups") &&
  text(v.detail) &&
  typeof v.told === "boolean";

// Null while links.json cannot be read, or is gone although the office had it.
function load(): Records | null {
  if (records) return records;
  const file = readCompanyFile("links.json", parseRecords);
  if (file === "unreadable") return null;
  if (file === null) {
    const settings = loadCompanySignIn();
    if (settings === "unreadable") return null;
    if (settings.hasRecords) {
      noteDamaged("links.json");
      return null;
    }
    return (records = { members: {}, removedAccounts: [] });
  }
  return (records = file);
}
function parseRecords({ members, removedAccounts }: Json): Records {
  if (
    !isJson(members) ||
    !Object.values(members).every(isRecord) ||
    !Array.isArray(removedAccounts) ||
    !removedAccounts.every((a) => typeof a === "string")
  )
    throw new Error("not the records");
  return {
    members: members as Record<string, CompanyAccount>,
    removedAccounts,
  };
}
function loadWritable(): Records {
  const now = load();
  if (!now) throw new Error("company accounts are unreadable");
  return now;
}
function save(next: Records): void {
  writeCompanyFile("links.json", { ...next });
  records = next;
  unsaved.records = false;
}
const withRecord = (
  now: Records,
  userId: string,
  record: CompanyAccount,
): Records => ({ ...now, members: { ...now.members, [userId]: record } });
function setRecord(userId: string, record: CompanyAccount): void {
  save(withRecord(loadWritable(), userId, record));
}

// links.json cannot be read, or the settings that say who may come in.
export function companyAccountsUnreadable(): boolean {
  return load() === null || loadCompanySignIn() === "unreadable";
}
// Which of the two it is. Missing records are lost too, also when only the lost
// settings knew that there were any.
export function companyDamage(): CompanyDamageWire {
  return {
    records: load() === null,
    settings: loadCompanySignIn() === "unreadable",
  };
}
// In place of a damaged file (start-empty.ts). Throws when it cannot be written,
// and then nothing changed. The refresh tokens go after it: they belong to
// accounts that nobody has now.
export function emptyCompanyRecords(): void {
  save({ members: {}, removedAccounts: [] });
  tokens = {};
  unsaved.tokens = true;
  flushCompanyRecords();
}
// The switch goes on only with a file, so a missing one is seen later.
export function makeCompanyRecords(): void {
  save(loadWritable());
}

// ---- Refresh tokens ----

// A damaged file reads as no tokens: the members sign in again, and each
// sign-in brings a new one.
function loadTokens(): Record<string, KeptToken> {
  if (tokens) return tokens;
  const file = readCompanyFile("refresh-tokens.json", (json) => json);
  const next: Record<string, KeptToken> = {};
  if (file !== null && file !== "unreadable")
    for (const [userId, v] of Object.entries(file))
      if (
        isJson(v) &&
        typeof v.token === "string" &&
        typeof v.account === "string" &&
        typeof v.clientKey === "string"
      )
        next[userId] = {
          token: v.token,
          account: v.account,
          clientKey: v.clientKey,
          endsAt: typeof v.endsAt === "number" ? v.endsAt : null,
        };
  return (tokens = next);
}
function setToken(userId: string, token: KeptToken | null): void {
  if (!token && !loadTokens()[userId]) return;
  const next = withToken(userId, token);
  writeCompanyFile("refresh-tokens.json", next);
  tokens = next;
  unsaved.tokens = false;
}
function withToken(userId: string, token: KeptToken | null) {
  const { [userId]: _old, ...rest } = loadTokens();
  return token ? { ...rest, [userId]: token } : rest;
}
// Null from the end of the sign-in on: the member is on hold then. Read and
// never written, so a clock that was wrong for a while costs nobody a token.
export function getCompanyToken(userId: string): KeptToken | null {
  const kept = loadTokens()[userId];
  if (!kept || (kept.endsAt !== null && Date.now() >= kept.endsAt)) return null;
  return kept;
}
// Whether the office holds a refresh token of this account and client already.
export function holdsCompanyToken(
  userId: string,
  account: string,
  clientKey: string,
): boolean {
  const held = getCompanyToken(userId);
  return held?.account === account && held.clientKey === clientKey;
}

// ---- Reads ----

export function getCompanyAccount(userId: string): CompanyAccount | null {
  return load()?.members[userId] ?? null;
}

export function accountKeyOf(identity: CompanyIdentity): string {
  return `${identity.issuer} ${identity.accountId}`;
}

const hashOf = (account: string) =>
  createHash("sha256").update(account).digest("hex");

// Who the person is (rules.ts). Throws while the records cannot be read.
export function whoHolds(identity: CompanyIdentity): Who {
  const { members, removedAccounts } = loadWritable();
  const account = accountKeyOf(identity);
  return whoIs({
    account,
    issuer: identity.issuer,
    verifiedEmailKey:
      identity.emailVerified && identity.email
        ? normalizeEmail(identity.email)
        : null,
    nameKey: lowercaseKey(identity.name ?? ""),
    members: listUsers().map((user) => {
      const email = getMemberEmail(user.id);
      const usable =
        !!email && (email.confirmedAt !== null || !!user.pendingSignIn);
      return {
        id: user.id,
        role: user.role,
        nameKey: lowercaseKey(user.name),
        emailKey: usable ? email.email : null,
      };
    }),
    removed: listRemovedMembers().map(({ user }) => ({
      id: user.id,
      nameKey: lowercaseKey(user.name),
    })),
    records: members,
    removedAccounts: removedAccounts.includes(hashOf(account)) ? [account] : [],
  });
}

function standingNow(userId: string) {
  const read = companyRules();
  const unreadable = read === "unreadable" || companyAccountsUnreadable();
  const rules = read === "unreadable" ? NO_RULES : read;
  const record = getCompanyAccount(userId) ?? undefined;
  const standing = standingOf({
    record,
    stored: getCompanyToken(userId),
    rules,
    unreadable,
    now: Date.now(),
  });
  return { standing, record, rules, unreadable };
}
// open, refused or on hold, now. "open" while the feature is hidden.
export function companyStanding(userId: string): Standing {
  return companySignInReady() ? standingNow(userId).standing : "open";
}

// Whether this way in works for the member now (rules.ts mayUse). A link of the
// admin socket always does, and a session that began with one only while the
// records cannot be read: its use gave the mark, or could not.
export function companyAllows(
  userId: string,
  way: WayIn,
  fromAdminSocket = false,
): boolean {
  if (!companySignInReady()) return true;
  const { standing, record, rules, unreadable } = standingNow(userId);
  return mayUse({
    way,
    standing,
    record,
    rules,
    fromAdminSocket: fromAdminSocket && (unreadable || way !== "session"),
  });
}
// Whether a link or code of this kind signs the member in. Null: a row from
// before member ids, which makes a member.
const LINK_WAYS = {
  owner: "sign-in-link",
  self: "device-link",
  confirm: "confirm-link",
  email: "email-code",
} as const satisfies Record<InviteKind, WayIn>;
export function companyLetsLink(
  userId: string | null,
  kind: InviteKind,
  fromAdminSocket: boolean,
): boolean {
  return !userId || companyAllows(userId, LINK_WAYS[kind], fromAdminSocket);
}
// Never decides: unreadable settings are a hold.
const NO_RULES = {
  on: true,
  onlyCompany: false,
  issuer: "",
  clientKey: "",
  allowedGroups: null,
  ownersGroup: null,
  autoMembers: false,
};

// ---- Writes ----

// A sign-in, or the click on "Connect this account". `at`: when the provider
// answered. The caller asked rules.ts in this same step.
export function saveCompanyAccount(
  userId: string,
  identity: CompanyIdentity,
  // Null keeps the one that the office holds.
  token: KeptToken | null,
  at: number,
): void {
  const { members } = loadWritable();
  const before = members[userId];
  const account = accountKeyOf(identity);
  if (token) setToken(userId, token);
  setRecord(userId, {
    ...afterSignIn({
      record: before,
      account,
      issuer: identity.issuer,
      now: at,
    }),
    email: identity.email,
    connectedAt: before?.account === account ? before.connectedAt : Date.now(),
  });
  standingsMayChange();
}

// By an owner or an admin revoke. False: there was no account.
export function disconnectCompanyAccount(userId: string): boolean {
  const before = loadWritable().members[userId];
  const had = !!before?.account;
  if (before && had)
    setRecord(userId, { ...before, ...afterDisconnect(before), email: null });
  setToken(userId, null);
  standingsMayChange();
  return had;
}

// ---- The check (check.ts) ----
//
// These change the memory first and write after: what they close is closed also
// when the disk is full. A failed write never throws and stops no later one;
// flushCompanyRecords() writes again.

function keepRecord(userId: string, record: CompanyAccount): void {
  records = withRecord(loadWritable(), userId, record);
  unsaved.records = true;
}
function keepToken(userId: string, token: KeptToken | null): void {
  if (!token && !loadTokens()[userId]) return;
  tokens = withToken(userId, token);
  unsaved.tokens = true;
}

// Writes what an earlier write could not. True when all is saved.
export function flushCompanyRecords(): boolean {
  // The token first (rules.ts, "refusal").
  if (unsaved.tokens && tokens)
    unsaved.tokens = !written("refresh-tokens.json", tokens);
  if (unsaved.records && records)
    unsaved.records = !written("links.json", { ...records });
  return !unsaved.tokens && !unsaved.records;
}
// The timer tries again every 30 seconds, so a failure is logged once.
const failing = new Set<CompanyFile>();
function written(name: CompanyFile, content: Json): boolean {
  try {
    writeCompanyFile(name, content);
    failing.delete(name);
    return true;
  } catch {
    if (!failing.has(name))
      console.error(`[company-sign-in] could not write ${name}`);
    failing.add(name);
    return false;
  }
}

// The new refresh token of a check, at once (rules.ts keepsNewToken). Returns
// the token that the check goes on with, or null: the office holds another one
// by now.
export function saveNewToken(
  userId: string,
  sent: KeptToken,
  token: string,
): KeptToken | null {
  if (!keepsNewToken({ sent, stored: getCompanyToken(userId) })) return null;
  if (token === sent.token) return sent;
  const next = { ...sent, token };
  keepToken(userId, next);
  flushCompanyRecords();
  return next;
}

export function saveGoodCheck(userId: string, at: number): void {
  const record = getCompanyAccount(userId);
  if (!record) return;
  keepRecord(userId, { ...record, ...afterGood(record, at) });
  flushCompanyRecords();
  standingsMayChange();
}

// The record says refused, and the refresh token goes when the provider refused
// the token itself. auth.ts ends the sessions and links in the same step.
export function refuseCompanyAccount(
  userId: string,
  dropToken: boolean,
  why: Pick<CompanyPause, "by" | "detail">,
): void {
  const record = getCompanyAccount(userId);
  if (!record) return;
  if (dropToken) keepToken(userId, null);
  // A person who is refused already can come back to the wall any time: the
  // pause stays the first one, and brings no new card.
  const pause = (record.refused && record.pause) || {
    ...why,
    at: Date.now(),
    told: false,
  };
  keepRecord(userId, { ...record, ...afterRefusal(record), pause });
  flushCompanyRecords();
  standingsMayChange();
}

// The owners' card listed these refused members. Changes no standing, so it
// reports none.
export function notePausesTold(userIds: readonly string[]): void {
  for (const userId of userIds) {
    const record = getCompanyAccount(userId);
    if (record?.pause)
      keepRecord(userId, { ...record, pause: { ...record.pause, told: true } });
  }
  flushCompanyRecords();
}

// The mark "Signs in without a company account". It ends a pause and
// disconnects the account.
export function exemptCompanyMember(userId: string): void {
  const before = loadWritable().members[userId];
  const now = Date.now();
  keepRecord(userId, {
    ...afterExempt(before, now),
    email: null,
    connectedAt: before?.connectedAt ?? now,
  });
  flushCompanyRecords();
  keepToken(userId, null);
  flushCompanyRecords();
  standingsMayChange();
}
// The use of a link of the admin socket gives the mark: it is the way back for
// a member whom their company account keeps out. Nothing while the feature is
// hidden, or off for a member with no record.
export function adminLinkUsed(userId: string): void {
  if (!companySignInReady()) return;
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return;
  if (rules.on || getCompanyAccount(userId)) exemptCompanyMember(userId);
}

// The member's record goes in the same step (rules.ts, "delete"). Their
// account's record stays, and says who was removed.
export function dropCompanyToken(userId: string): void {
  setToken(userId, null);
}

export function _testResetCompanyAccounts(): void {
  records = null;
  tokens = null;
  unsaved.records = unsaved.tokens = false;
  failing.clear();
  standingsMayChange = () => {};
}
