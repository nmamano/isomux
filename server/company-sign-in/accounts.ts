// The members' company accounts: links.json, and the newest refresh token of
// each in refresh-tokens.json (out of backups). A member has at most one
// account, and an account belongs to at most one member. What a record means,
// and the order of the writes, is in rules.ts.
//
// Every function here is synchronous: the checks and the write of one step
// cannot interleave with another request.

import { createHash } from "crypto";
import { normalizeEmail } from "../../shared/member-email.ts";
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
  type Json,
} from "./files.ts";
import type { CompanyIdentity } from "./provider.ts";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import {
  afterDisconnect,
  afterSignIn,
  mayUse,
  standingOf,
  whoIs,
  type AccountRecord,
  type StoredToken,
  type WayIn,
  type Who,
} from "./rules.ts";
import { companyRules, loadCompanySignIn } from "./settings.ts";

export interface CompanyAccount extends AccountRecord {
  // As the provider named it at the last sign-in; for people only.
  email: string | null;
  connectedAt: number;
}

interface Records {
  members: Record<string, CompanyAccount>;
  // Hashes of the accounts whose removed member is gone for good.
  removedAccounts: string[];
}

let records: Records | null = null;
let tokens: Record<string, StoredToken> | null = null;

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
    typeof v.connectedAt === "number"
  );
}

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
}
function setRecord(userId: string, record: CompanyAccount | undefined): void {
  const now = loadWritable();
  const { [userId]: _old, ...rest } = now.members;
  save({ ...now, members: record ? { ...rest, [userId]: record } : rest });
}

// links.json cannot be read, or the settings that say who may come in.
export function companyAccountsUnreadable(): boolean {
  return load() === null || loadCompanySignIn() === "unreadable";
}
// The switch goes on only with a file, so a missing one is seen later.
export function makeCompanyRecords(): void {
  save(loadWritable());
}

// ---- Refresh tokens ----

// A damaged file reads as no tokens: the members sign in again, and each
// sign-in brings a new one.
function loadTokens(): Record<string, StoredToken> {
  if (tokens) return tokens;
  const file = readCompanyFile("refresh-tokens.json", (json) => json);
  const next: Record<string, StoredToken> = {};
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
        };
  return (tokens = next);
}
function setToken(userId: string, token: StoredToken | null): void {
  const { [userId]: old, ...rest } = loadTokens();
  if (!token && !old) return;
  const next = token ? { ...rest, [userId]: token } : rest;
  writeCompanyFile("refresh-tokens.json", next);
  tokens = next;
}
export function getCompanyToken(userId: string): StoredToken | null {
  return loadTokens()[userId] ?? null;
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

// Whether this way in works for the member now (rules.ts mayUse).
export function companyAllows(
  userId: string,
  way: WayIn,
  fromAdminSocket = false,
): boolean {
  if (!companySignInReady()) return true;
  const rules = companyRules();
  const unreadable = rules === "unreadable" || companyAccountsUnreadable();
  const record = getCompanyAccount(userId) ?? undefined;
  const known = rules === "unreadable" ? NO_RULES : rules;
  return mayUse({
    way,
    standing: standingOf({
      record,
      stored: getCompanyToken(userId),
      rules: known,
      unreadable,
      now: Date.now(),
    }),
    record,
    rules: known,
    fromAdminSocket,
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
  token: StoredToken | null,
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
}

// By an owner or an admin revoke. False: there was no account.
export function disconnectCompanyAccount(userId: string): boolean {
  const before = loadWritable().members[userId];
  const had = !!before?.account;
  if (before && had)
    setRecord(userId, { ...before, ...afterDisconnect(before), email: null });
  setToken(userId, null);
  return had;
}

// The member's record goes in the same step (rules.ts, "delete"). Their
// account's record stays, and says who was removed.
export function dropCompanyToken(userId: string): void {
  setToken(userId, null);
}

export function _testResetCompanyAccounts(): void {
  records = null;
  tokens = null;
}
