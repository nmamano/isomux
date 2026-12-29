// The decisions of company sign-in as pure functions on plain data: no file,
// clock, crypto or network. The server calls them, and so does the model in
// formal/company-sign-in, which searches every order of its steps. Times, ids
// and hashes come in as arguments (internal-docs/company-sign-in-design.md).
//
// The order of the writes. A stop or a failed write between two of them must
// leave no way in open, and the model stops after each one.
//   sign-in:    refresh token, account record (it ends a pause), role, session.
//               The same for a Connect, without the role and the session.
//   first sign-in: the seat, then in one step with everything read again: the
//               member's record (a member, never an owner), then as a sign-in.
//               A stop after the record leaves a member whom nobody can sign
//               in as; the owners' card then offers to connect the account.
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
//               before the groups are known; then the account record, then the
//               role. A role that was not saved is decided again at the next
//               check.
//   disconnect: account record (a refused pause stays), refresh token.
//   mark:       account record, refresh token. An owner takes the mark away:
//               account record, then, when a refusal is back, as after one.
//   revoke:     sessions, links, email, what office-sign-out.ts ends (paired
//               devices, an office move, notifications, chat bridges), account
//               record, refresh token. The office's part is first: a disconnect
//               can end a hold, and what waited then goes out.
//   delete:     refresh token, member record, in one step with no await, after
//               the wait for the chat bridges: a sign-in during that wait
//               writes a token, and a restore would then open the member. The
//               account record stays: a record whose member is gone reads as a
//               removed account.
//   restore:    member record only. No refresh token, so the member is on hold,
//               or refused as before. From the owners' card also the account
//               record, when the account is one that they had before. A stop
//               between the two leaves them back without it, and the card then
//               offers to connect it.
//   card:       "Connect to Anna": account record, refresh token goes. "Create
//               as a new member": the seat, then as a first sign-in, without a
//               refresh token and a session. The write of the account record
//               also takes the account from the removed member who had it.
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
  // By the provider or the groups. The mark covers it: it is back when an owner
  // takes the mark away.
  refused: boolean;
  lastGoodAt: number;
  // The mark "Signs in without a company account": never checked, keeps links
  // and codes. The mark and an account exclude each other.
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
  // Issuer and groups claim: the name of a group means something only there.
  groupsKey: string;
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
  if (record?.exempt) return "open";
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

// Whether "Only company accounts" takes the last way to sign in from this
// member. It goes on only when that is so for nobody.
export function onlyCompanyShutsOut(input: {
  standing: Standing;
  record: AccountRecord | undefined;
}): boolean {
  const { standing, record } = input;
  return standing === "open" && !(record?.account || record?.exempt);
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
  // An owner removed the member who had it. They sign in with it, and an owner
  // decides on the card.
  | "account_removed"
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
  if (who.kind === "removed") return { ok: false, reason: "account_removed" };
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
  | { kind: "removed"; id: string }
  // The 30 days are over. `alike`: a member of now with their address or name:
  // an owner can have added them again by hand.
  | { kind: "removed"; id: null; alike: string | null }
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
  const byEmail =
    input.verifiedEmailKey === null
      ? undefined
      : members.find((member) => member.emailKey === input.verifiedEmailKey);
  const byName = members.find((member) => member.nameKey === input.nameKey);
  if (input.removedAccounts.includes(input.account))
    return {
      kind: "removed",
      id: null,
      alike: (byEmail ?? byName)?.id ?? null,
    };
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
  const sameName =
    byName ?? input.removed.find((member) => member.nameKey === input.nameKey);
  if (sameName) return { kind: "same-name", id: sameName.id };
  return { kind: "new" };
}

// Nobody holds the account. "make" goes through takeSeat, which waits for the
// network; the caller asks settleCallback() and this again in the step that
// makes the member, so two first sign-ins of one person make one member.
export function decideNewcomer(input: {
  who: Who;
  rules: CompanyRules;
}): "make" | "ask-owners" {
  return input.who.kind === "new" && input.rules.on && input.rules.autoMembers
    ? "make"
    : "ask-owners";
}

// The owners' card: the member whom the person can be, by their name or address.
// They can be an owner or a removed member, whom no card connects.
export function alikeOf(who: Who): string | null {
  if (who.kind === "same-name" || who.kind === "same-email") return who.id;
  return who.kind === "removed" && who.id === null ? who.alike : null;
}

// The owners' card: whether it offers "Connect to Anna". An owner connects
// their own account, in their own session. A member who is connected and not
// refused is disconnected first. The caller also asks that nobody holds the
// account by now, and takes it out of removedAccounts.
export function ownerMayConnect(input: {
  who: Who;
  issuer: string;
  members: readonly MemberFacts[];
  records: Readonly<Record<string, AccountRecord>>;
}): boolean {
  const alike = alikeOf(input.who);
  if (alike === null) return false;
  const member = input.members.find(({ id }) => id === alike);
  const record = input.records[alike];
  return (
    member?.role === "member" &&
    (!record?.account || record.refused || record.issuer !== input.issuer)
  );
}

// The owners' card: whether it offers "Restore". It connects the account again
// when the member had it before (afterOwnerConnects).
export function ownerMayRestore(input: {
  who: Who;
  // Settings > Removed members.
  removed: readonly Pick<MemberFacts, "id">[];
}): boolean {
  const { who } = input;
  return (
    who.kind === "removed" && input.removed.some(({ id }) => id === who.id)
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

// Whether an owner can come in: they are signed in, or have the mark, or the
// provider of now lets them in. An open owner who only waits for a new link is
// no way back into the office.
export function ownerCanComeIn(input: {
  standing: Standing;
  signedIn: boolean;
  record: AccountRecord | undefined;
  rules: CompanyRules;
}): boolean {
  const { record, rules } = input;
  if (input.standing !== "open") return false;
  if (input.signedIn || record?.exempt) return true;
  return !!record?.account && record.issuer === rules.issuer;
}

// Whether the owners group decides the role of this member, so nobody changes
// it by hand. Of a refused one no check decides: the next sign-in does.
export function groupDecidesRole(input: {
  record: AccountRecord | undefined;
  rules: CompanyRules;
}): boolean {
  const { record, rules } = input;
  return (
    rules.on &&
    rules.ownersGroup !== null &&
    !!record?.account &&
    record.issuer === rules.issuer &&
    !record.refused
  );
}

// The role after a sign-in or a good check. Without an owners group no claim
// changes a role.
export function roleAfter(input: {
  role: "owner" | "member";
  inOwnersGroup: boolean;
  rules: CompanyRules;
  // Another owner who can come in (ownerCanComeIn).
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
  // `groupsKey`: of the claim that was read, or null when the groups were not
  // read, because no rule needed them then.
  | { kind: "groups"; groups: Groups; groupsKey: string | null }
  // The provider refuses the token: checkRefresh in provider.ts.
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
  | { do: "cannot-tell" }
  // The answer does not say what the rules of now need. The next turn asks again.
  | { do: "ask-again" };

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
  // The owner chose groups, or another claim, while the check ran.
  const needed = rules.allowedGroups !== null || rules.ownersGroup !== null;
  if (needed && answer.groupsKey !== rules.groupsKey)
    return { do: "ask-again" };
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

// Every account that the member has or had.
export function accountsOf(record: AccountRecord | undefined): string[] {
  if (!record) return [];
  return record.account
    ? [...record.formerAccounts, record.account]
    : [...record.formerAccounts];
}
// What goes to removedAccounts when Removed members drops a person: their
// accounts, but one that another record holds by now.
export function purgedAccounts(
  gone: AccountRecord | undefined,
  others: readonly AccountRecord[],
): string[] {
  return accountsOf(gone).filter(
    (account) => !others.some((other) => other.account === account),
  );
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

// The mark, by an owner or by the USE of an admin socket link. It ends a pause,
// and covers a refusal.
export function afterExempt(
  record: AccountRecord | undefined,
  now: number,
): AccountRecord {
  return {
    account: null,
    issuer: null,
    formerAccounts: formerOf(record, null),
    refused: record?.refused ?? false,
    lastGoodAt: now,
    exempt: true,
  };
}

// An owner takes the mark away. A refusal that it covered is back: an owner who
// marked the wrong member and corrects it opens nothing.
export function afterMarkTaken(record: AccountRecord): AccountRecord {
  return { ...record, exempt: false };
}
