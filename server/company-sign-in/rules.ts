// The decisions of company sign-in as pure functions on plain data: no file,
// clock, crypto or network. The server calls them, and so does the model in
// formal/company-sign-in, which searches every order of its steps. Times, ids
// and hashes come in as arguments (internal-docs/company-sign-in-design.md).
//
// The order of the writes. A stop or a failed write between two of them must
// leave no way in open, and the model stops after each one.
//   sign-in:    refresh token, account record (it ends a pause), session.
//               The same for a Connect, without the session.
//   refusal:    memory first (the ways in close at once), then the refresh
//               token goes when the provider refused it, then the account
//               record, then sessions, links and codes. A failed write opens
//               nothing again and stops no later write; the check timer writes
//               again until all is saved. With the token gone, a stop before
//               the record leaves the member on hold.
//   start:      the sessions, links and codes of each refused member end again:
//               a stop can have come before they were saved, and the next
//               sign-in would open them. The same when damaged records are put
//               back while the office runs, at the first good read.
//   check:      a new refresh token at once when it arrives (keepsNewToken),
//               before the groups are known; then the account record.
//   disconnect: account record (a refused pause stays), refresh token.
//   revoke:     sessions, links, email, account record, refresh token, devices.
//   delete:     refresh token, member record, in one step with no await, after
//               the wait for the chat bridges: a sign-in during that wait
//               writes a token, and a restore would then open the member. The
//               account record stays: a record whose member is gone reads as a
//               removed account.
//   restore:    member record only. No refresh token, so the member is on hold,
//               or refused as before.
//   settings:   the client secret, then settings.json.

export const HOLD_AFTER_MS = 24 * 60 * 60 * 1000;

// ---- What is stored ----

export interface AccountRecord {
  // "<issuer> <account id>", or null: disconnected by an owner or a revoke, or
  // the mark.
  account: string | null;
  issuer: string | null;
  // The accounts that this member had before. They count only when the member is
  // removed: their people do not come back by themselves.
  formerAccounts: readonly string[];
  refused: boolean;
  lastGoodAt: number;
  // Signs in without a company account: never checked, keeps links and codes.
  // The mark and an account exclude each other.
  exempt: boolean;
}

// The refresh token of a member, with the account and the client it came from.
// A token of another account counts as none: a sign-in saves the token first,
// and the write of the record can fail.
export interface StoredToken {
  token: string;
  account: string;
  clientKey: string;
}

export interface CompanyRules {
  on: boolean;
  onlyCompany: boolean;
  issuer: string;
  // Issuer and client ID.
  clientKey: string;
  // Null: everyone the provider lets in.
  allowedGroups: string[] | null;
  ownersGroup: string | null;
  autoMembers: boolean;
}

// ---- Pause ----

export type Standing = "open" | "refused" | "hold";

// Computed at each use and never stored, so an office that was off for two days
// lets nobody in before their check.
export function standingOf(input: {
  // Undefined: this member never had an account or a mark.
  record: AccountRecord | undefined;
  stored: StoredToken | null;
  rules: CompanyRules;
  // links.json or settings.json cannot be read.
  unreadable: boolean;
  now: number;
}): Standing {
  const { record, rules } = input;
  if (input.unreadable) return "hold";
  if (record?.refused) return "refused";
  if (!rules.on || !record?.account) return "open";
  if (input.stored?.account !== record.account) return "hold";
  return input.now - record.lastGoodAt >= HOLD_AFTER_MS ? "hold" : "open";
}

// The ways in, and what acts for a member with nobody signed in. app-session
// and terminal go with a session.
export type WayIn =
  | "session"
  | "app-session"
  | "terminal"
  | "sign-in-link"
  | "device-link"
  | "confirm-link"
  | "email-code"
  | "api-token"
  | "pairing"
  | "pairing-code"
  | "schedule"
  | "scheduled-message"
  | "webhook"
  | "chat-bridge"
  | "move-code"
  | "push";

const LINKS_AND_CODES: readonly WayIn[] = [
  "sign-in-link",
  "device-link",
  "confirm-link",
  "email-code",
];

// Asked at each use, and again in the step that writes a new credential (a
// link, a token, a pairing): the request can have waited since it was allowed.
// A schedule, a webhook and a scheduled message ask only at each use. For a way
// that a member makes for somebody else, both are asked.
export function mayUse(input: {
  way: WayIn;
  standing: Standing;
  record: AccountRecord | undefined;
  rules: CompanyRules;
  // The session or link came from the admin socket while the records cannot be
  // read: the mark cannot be saved then.
  fromAdminSocket: boolean;
}): boolean {
  const { way, record, rules } = input;
  // Its use gives the mark, which ends the pause.
  if (input.fromAdminSocket && way === "sign-in-link") return true;
  if (input.standing !== "open")
    return input.fromAdminSocket && input.standing === "hold";
  if (!rules.on || !LINKS_AND_CODES.includes(way) || input.fromAdminSocket)
    return true;
  if (record?.account) return false;
  return !rules.onlyCompany || record?.exempt === true;
}

// ---- The callback ----

export type CallbackPurpose =
  | { kind: "sign-in" }
  // The session that started it.
  | { kind: "connect" | "test"; session: string };

export interface PendingFacts {
  state: string;
  providerHash: string;
  purpose: CallbackPurpose;
  expiresAt: number;
}

export type AdmitRefusal =
  "no_pending" | "expired" | "state" | "provider_changed" | "session";

// Before the exchange. A refused callback calls nobody.
export function admitCallback(input: {
  // Null when the cookie is absent, changed or sealed by another boot.
  pending: PendingFacts | null;
  state: string | null;
  // The live session of the browser that brings the callback.
  session: string | null;
  // The provider that the purpose uses now: the draft for a test, else the
  // live one; null with none.
  providerHash: string | null;
  now: number;
}): { ok: true } | { ok: false; reason: AdmitRefusal } {
  const { pending } = input;
  if (!pending) return { ok: false, reason: "no_pending" };
  if (input.now >= pending.expiresAt) return { ok: false, reason: "expired" };
  if (input.state !== pending.state) return { ok: false, reason: "state" };
  if (input.providerHash !== pending.providerHash)
    return { ok: false, reason: "provider_changed" };
  if (
    pending.purpose.kind !== "sign-in" &&
    pending.purpose.session !== input.session
  )
    return { ok: false, reason: "session" };
  return { ok: true };
}

export type CallbackResult =
  | { do: "sign-in"; member: string }
  // Keeps the account in memory for this session. Connect and Test show whose
  // account it is, and connect it only on a click (decideConnect).
  | { do: "show"; member: string }
  // The provider answered as a check would: the groups no longer allow the
  // member who holds this account.
  | { do: "refuse"; member: string }
  // Nobody holds the account: decideNewcomer() says what happens.
  | { do: "newcomer" }
  | {
      do: "provider_changed" | "not_allowed" | "conflict" | "session_ended";
    };

// After the exchange. The caller reads every input again here, in the step that
// writes, with no await between them: the exchange waited for the provider, and
// meanwhile a session can end, the settings can change, and a member can be
// paused or removed.
export function settleCallback(input: {
  purpose: CallbackPurpose;
  // The provider the exchange used, and the one the purpose uses now.
  usedProviderHash: string;
  providerHash: string | null;
  entry: Entry;
  who: Who;
  // The member of the browser's session, null when it ended or may not be used.
  sessionMember: string | null;
}): CallbackResult {
  const { entry, who, sessionMember } = input;
  if (input.providerHash !== input.usedProviderHash)
    return { do: "provider_changed" };
  if (input.purpose.kind !== "sign-in")
    return sessionMember
      ? { do: "show", member: sessionMember }
      : { do: "session_ended" };
  const holder = who.kind === "member" && who.by === "account";
  if (!entry.ok)
    return holder && entry.reason === "not_in_group"
      ? { do: "refuse", member: who.id }
      : { do: "not_allowed" };
  // A foreign page can open the wall's link in a browser that is signed in, so
  // no session gives way to another member's, a new one included.
  if (who.kind !== "member")
    return { do: sessionMember ? "conflict" : "newcomer" };
  if (sessionMember && sessionMember !== who.id) return { do: "conflict" };
  return { do: "sign-in", member: who.id };
}

export type ConnectRefusal =
  | "session_ended"
  | "provider_changed"
  | "not_allowed"
  | "account_taken"
  | "member_has_account";

// The click on "Connect this account": the member saw its name and email. The
// account came back in this session, by Connect or by a passed test.
export function decideConnect(input: {
  account: string;
  issuer: string;
  entry: Entry;
  usedProviderHash: string;
  // The live provider, or the draft after a test.
  providerHash: string | null;
  who: Who;
  sessionMember: string | null;
  record: AccountRecord | undefined;
}): { ok: true } | { ok: false; reason: ConnectRefusal } {
  const { who, sessionMember, record } = input;
  if (!sessionMember) return { ok: false, reason: "session_ended" };
  if (input.providerHash !== input.usedProviderHash)
    return { ok: false, reason: "provider_changed" };
  if (!input.entry.ok) return { ok: false, reason: "not_allowed" };
  if (who.kind === "removed") return { ok: false, reason: "account_taken" };
  if (who.kind === "member" && who.by === "account" && who.id !== sessionMember)
    return { ok: false, reason: "account_taken" };
  // An account of an earlier issuer may be replaced; one of this issuer is
  // disconnected first.
  if (
    record?.account &&
    record.account !== input.account &&
    record.issuer === input.issuer
  )
    return { ok: false, reason: "member_has_account" };
  return { ok: true };
}

// ---- Who the person is ----

export interface MemberFacts {
  id: string;
  role: "owner" | "member";
  nameKey: string;
  // The address the wall would accept for this member (emailLinkUsable).
  emailKey: string | null;
}

export type Who =
  | { kind: "member"; id: string; by: "account" | "email" }
  | { kind: "removed"; id: string | null }
  // The id can be a removed member's: they keep their name for the 30 days.
  | { kind: "same-name"; id: string }
  // The address is of a member whom the email rule may not link.
  | { kind: "same-email"; id: string }
  | { kind: "new" };

export function whoIs(input: {
  account: string;
  issuer: string;
  // Null when the provider does not say that the address is verified.
  verifiedEmailKey: string | null;
  nameKey: string;
  members: readonly MemberFacts[];
  // Settings > Removed members.
  removed: readonly Pick<MemberFacts, "id" | "nameKey">[];
  // By member id. A record whose member is gone is a removed member's.
  records: Readonly<Record<string, AccountRecord>>;
  // Accounts whose removed member was purged.
  removedAccounts: readonly string[];
}): Who {
  const { members, records } = input;
  const inOffice = (id: string) => members.some((member) => member.id === id);
  for (const [id, record] of Object.entries(records)) {
    if (record.account !== input.account) continue;
    return inOffice(id)
      ? { kind: "member", id, by: "account" }
      : { kind: "removed", id };
  }
  for (const [id, record] of Object.entries(records))
    if (!inOffice(id) && record.formerAccounts.includes(input.account))
      return { kind: "removed", id };
  if (input.removedAccounts.includes(input.account))
    return { kind: "removed", id: null };
  const byEmail =
    input.verifiedEmailKey === null
      ? undefined
      : members.find((member) => member.emailKey === input.verifiedEmailKey);
  if (byEmail) {
    const record = records[byEmail.id];
    // An account of an earlier issuer does not count.
    const connected = !!record?.account && record.issuer === input.issuer;
    // Refused: IT can give the address of a person who left to a new one.
    if (
      byEmail.role !== "owner" &&
      !connected &&
      !record?.exempt &&
      !record?.refused
    )
      return { kind: "member", id: byEmail.id, by: "email" };
    return { kind: "same-email", id: byEmail.id };
  }
  const sameName = [...members, ...input.removed].find(
    (member) => member.nameKey === input.nameKey,
  );
  if (sameName) return { kind: "same-name", id: sameName.id };
  return { kind: "new" };
}

// Nobody holds the account. "make" goes through takeSeat, which waits for the
// network; the caller asks whoIs() and this again in the step that makes the
// member, so two first sign-ins of one person make one member.
export function decideNewcomer(input: {
  who: Who;
  rules: CompanyRules;
}): "make" | "ask-owners" {
  return input.who.kind === "new" && input.rules.on && input.rules.autoMembers
    ? "make"
    : "ask-owners";
}

// The owners' card: whether it offers "Connect to Anna". An owner connects
// their own account, in their own session. A member who is connected and not
// refused is disconnected first. The caller also asks that nobody holds the
// account by now.
export function ownerMayConnect(input: {
  who: Who;
  issuer: string;
  members: readonly MemberFacts[];
  records: Readonly<Record<string, AccountRecord>>;
}): boolean {
  const { who } = input;
  if (who.kind !== "same-name" && who.kind !== "same-email") return false;
  const member = input.members.find(({ id }) => id === who.id);
  const record = input.records[who.id];
  return (
    member?.role === "member" &&
    (!record?.account || record.refused || record.issuer !== input.issuer)
  );
}

// ---- Groups and roles ----

export type Groups = readonly string[] | "too-many";
export type Entry =
  | { ok: true; inOwnersGroup: boolean }
  | { ok: false; reason: "not_in_group" | "too_many_groups" };

// The owners group alone does not let a person in.
export function entryOf(groups: Groups, rules: CompanyRules): Entry {
  if (groups === "too-many") {
    // Without any group to look for, the marker does not matter.
    if (rules.allowedGroups || rules.ownersGroup)
      return { ok: false, reason: "too_many_groups" };
    return { ok: true, inOwnersGroup: false };
  }
  const allowed = rules.allowedGroups;
  if (allowed && !allowed.some((group) => groups.includes(group)))
    return { ok: false, reason: "not_in_group" };
  return {
    ok: true,
    inOwnersGroup:
      rules.ownersGroup !== null && groups.includes(rules.ownersGroup),
  };
}

// The role after a sign-in or a good check. Without an owners group no claim
// changes a role.
export function roleAfter(input: {
  role: "owner" | "member";
  inOwnersGroup: boolean;
  rules: CompanyRules;
  // Another owner whose standing is open.
  otherOpenOwner: boolean;
}): { role: "owner" | "member"; tellOwners: boolean } {
  const { role, rules } = input;
  if (rules.ownersGroup === null) return { role, tellOwners: false };
  if (input.inOwnersGroup) return { role: "owner", tellOwners: false };
  if (role === "owner" && !input.otherOpenOwner)
    return { role: "owner", tellOwners: true };
  return { role: "member", tellOwners: false };
}

// ---- The check ----

export type CheckAnswer =
  | { kind: "groups"; groups: Groups }
  // invalid_grant, interaction_required, or access_denied: Okta's answer for a
  // person who is not assigned to the app any more.
  | { kind: "refused" }
  // No answer, an answer that names another account, an error of the client or
  // the server, anything else.
  | { kind: "unknown" };

export type CheckResult =
  | { do: "nothing" }
  // For roleAfter().
  | { do: "good"; inOwnersGroup: boolean }
  // `dropToken`: the provider refused the token itself. Kept, it would count at
  // a later sign-in that brings no new one (Google).
  | { do: "refuse"; dropToken: boolean }
  | { do: "cannot-tell" };

// A check gets a new refresh token, and the old one is spent. Asked and saved
// before anything else, whatever the switch and the groups say: an answer that
// is lost after this costs nothing.
export function keepsNewToken(input: {
  sent: StoredToken;
  stored: StoredToken | null;
}): boolean {
  const { sent, stored } = input;
  return (
    stored?.token === sent.token &&
    stored.account === sent.account &&
    stored.clientKey === sent.clientKey
  );
}

// When the answer arrives, with everything read again then. `sent` is the token
// that the check used, or the new one that it got and saved.
export function settleCheck(input: {
  answer: CheckAnswer;
  sent: StoredToken;
  stored: StoredToken | null;
  record: AccountRecord | undefined;
  rules: CompanyRules;
}): CheckResult {
  const { answer, sent, stored, record, rules } = input;
  if (!rules.on || !record?.account || !stored) return { do: "nothing" };
  if (stored.account !== record.account) return { do: "nothing" };
  if (stored.token !== sent.token || stored.clientKey !== sent.clientKey)
    return { do: "nothing" };
  if (sent.clientKey !== rules.clientKey) return { do: "nothing" };
  // A refusal ends only by a sign-in or an owner.
  if (record.refused) return { do: "nothing" };
  if (answer.kind === "refused") return { do: "refuse", dropToken: true };
  if (answer.kind === "unknown") return { do: "cannot-tell" };
  const entry = entryOf(answer.groups, rules);
  if (entry.ok) return { do: "good", inOwnersGroup: entry.inOwnersGroup };
  return entry.reason === "too_many_groups"
    ? { do: "cannot-tell" }
    : { do: "refuse", dropToken: false };
}

// A check asks only for a member whom an answer can change.
export function mayCheck(input: {
  record: AccountRecord | undefined;
  stored: StoredToken | null;
  rules: CompanyRules;
}): boolean {
  const { record, stored, rules } = input;
  return (
    rules.on &&
    !!record?.account &&
    !record.refused &&
    stored?.account === record.account &&
    stored.clientKey === rules.clientKey
  );
}

// ---- What each action leaves in the record ----

// Every account that the member has or had. They go to removedAccounts when
// Removed members drops the person.
export function accountsOf(record: AccountRecord | undefined): string[] {
  if (!record) return [];
  return record.account
    ? [...record.formerAccounts, record.account]
    : [...record.formerAccounts];
}
const formerOf = (record: AccountRecord | undefined, now: string | null) =>
  accountsOf(record).filter((account) => account !== now);

export function afterSignIn(input: {
  record: AccountRecord | undefined;
  account: string;
  issuer: string;
  now: number;
}): AccountRecord {
  return {
    account: input.account,
    issuer: input.issuer,
    formerAccounts: formerOf(input.record, input.account),
    refused: false,
    lastGoodAt: input.now,
    exempt: false,
  };
}

export function afterGood(record: AccountRecord, now: number): AccountRecord {
  return { ...record, lastGoodAt: now };
}

export function afterRefusal(record: AccountRecord): AccountRecord {
  return { ...record, refused: true };
}

// By an owner or an admin revoke. A refused pause and the mark stay.
export function afterDisconnect(
  record: AccountRecord | undefined,
): AccountRecord | undefined {
  if (!record) return undefined;
  return {
    ...record,
    account: null,
    issuer: null,
    formerAccounts: formerOf(record, null),
  };
}

// An owner's card: "Connect to Anna", or the record of the new member that the
// card makes. Nobody showed the account in this step, so the member is on hold
// until they sign in. A refused pause also waits for that: an owner who sees a
// mistake disconnects the account again.
export function afterOwnerConnects(input: {
  record: AccountRecord | undefined;
  account: string;
  issuer: string;
}): AccountRecord {
  return {
    account: input.account,
    issuer: input.issuer,
    formerAccounts: formerOf(input.record, input.account),
    refused: input.record?.refused ?? false,
    lastGoodAt: 0,
    exempt: false,
  };
}

// "Create as a new member" for an account of a removed member: their record
// lets it go, and keeps a refusal.
export function afterAccountLeaves(
  record: AccountRecord,
  account: string,
): AccountRecord {
  const mine = record.account === account;
  return {
    ...record,
    account: mine ? null : record.account,
    issuer: mine ? null : record.issuer,
    formerAccounts: record.formerAccounts.filter((other) => other !== account),
  };
}

// The mark, by an owner or by the USE of an admin socket link. It ends a pause.
export function afterExempt(
  record: AccountRecord | undefined,
  now: number,
): AccountRecord {
  return {
    account: null,
    issuer: null,
    formerAccounts: formerOf(record, null),
    refused: false,
    lastGoodAt: now,
    exempt: true,
  };
}
