// Company sign-in, who a person is: the shipped decisions of
// server/company-sign-in/rules.ts over members who are connected,
// disconnected, refused, removed and restored, and over addresses that change
// hands. Writes and checks are one step here; check.tla.ts takes them apart.
// "Ghost" marks what the steps write down only for the rules.
import {
  accountsOf,
  afterAccountLeaves,
  afterDisconnect,
  afterExempt,
  afterOwnerConnects,
  afterRefusal,
  afterSignIn,
  decideConnect,
  decideNewcomer,
  entryOf,
  ownerMayConnect,
  settleCallback,
  standingOf,
  whoIs,
  type AccountRecord,
  type CompanyRules,
  type MemberFacts,
  type Who,
} from "../../server/company-sign-in/rules.ts";

const MAX_STEPS: number = 5;
const MAX_MADE: number = 4; // members ever made, the first two included
const SEATS: number = 4;
const AUTO: boolean = true; // members are made at the first sign-in
const AUTO_ENDS: boolean = false; // an owner turns that off
const CONNECTED: boolean = true; // Anna starts with their account
const SAME_NAME: boolean = false; // Nora has Anna's name
const OTHER_NAME: boolean = false; // Anna has another one at the provider
const NEW_ISSUER: boolean = false; // the company changes its provider
const ROLES: boolean = false; // an owner changes roles by hand
const REMOVALS: boolean = false; // delete, restore, the end of the 30 days
const TYPED: boolean = false; // an owner adds a member with a typed address

type Person = "olga" | "anna" | "nora" | "mallory";
type Address = "olga@" | "anna@";
// m0 is Olga, an owner; m1 is Anna. The others are made on the way.
type Id = "m0" | "m1" | "m2" | "m3";
// The address only when the provider calls it verified.
type Seat = { person: Person; address: Address | null };
type Session = { member: string; person: Person };

let steps = 0;
let made = 2;
let members: MemberFacts[] = [
  { id: "m0", role: "owner", nameKey: "olga", emailKey: "olga@" },
  { id: "m1", role: "member", nameKey: "anna", emailKey: "anna@" },
];
// At the provider: who holds each address. IT can give Anna's to Nora.
let mailbox: Record<Address, Person> = { "olga@": "olga", "anna@": "anna" };
let issuer: "one" | "two" = "one";
let records: Record<string, AccountRecord> = CONNECTED
  ? {
      m1: afterSignIn({
        record: undefined,
        account: "one anna",
        issuer: "one",
        now: 1,
      }),
    }
  : {};
// Whose refresh token the office holds, by member.
let tokens: Record<string, string> = CONNECTED ? { m1: "one anna" } : {};
let sessions: Session[] = [];
let removed: MemberFacts[] = []; // Removed members, for 30 days
let purged: string[] = []; // accounts of removed members, after the 30 days
let seats: Seat[] = []; // first sign-ins that wait for the seat call
let card: { who: Who; person: Person } | null = null; // the owners' card
let auto = AUTO;

// Ghost: the last sign-in, or "Connect to Anna" on the owners' card; null after
// any other step.
let last: {
  what: "account" | "email" | "make" | "card";
  person: Person;
  member: string;
  before: MemberFacts | null; // the member just before
  exempt: boolean;
  held: string | null; // the account they had
  out: boolean; // refused by the provider
} | null = null;
// Ghost: the account of each member, by what was done and not by the record.
let holds: Record<string, string> = CONNECTED ? { m1: "one anna" } : {};
// Ghost: refused by the provider, and no sign-in or mark since then.
let out: string[] = [];
// Ghost: must sign in at the provider before anything opens.
let mustSignIn: string[] = [];
// Ghost: accounts whose person an owner removed, and no owner let in again.
let banned: string[] = [];
// Ghost: every account that a member ever had, for `banned`.
let had: [string, string][] = CONNECTED ? [["m1", "one anna"]] : [];

const accountOf = (person: Person) => `${issuer} ${person}`;
const nameOf = (person: Person) => {
  if (person === "nora" && SAME_NAME) return "anna";
  return person === "anna" && OTHER_NAME ? "ann" : person;
};
const rules = (): CompanyRules => ({
  on: true,
  onlyCompany: false,
  issuer,
  clientKey: issuer,
  allowedGroups: null,
  ownersGroup: null,
  autoMembers: auto,
});
const who = (seat: Seat) =>
  whoIs({
    account: accountOf(seat.person),
    issuer,
    verifiedEmailKey: seat.address,
    nameKey: nameOf(seat.person),
    members,
    removed,
    records,
    removedAccounts: purged,
  });
const memberOf = (id: string) => members.find((m) => m.id === id) ?? null;
const standing = (id: string) =>
  standingOf({
    record: records[id],
    stored: tokens[id]
      ? { token: "t", account: tokens[id], clientKey: issuer }
      : null,
    rules: rules(),
    unreadable: false,
    now: 1,
  });
const step = (possible: boolean) => {
  if (!possible || steps === MAX_STEPS) return false;
  steps = steps + 1;
  last = null;
  return true;
};
const without = (list: string[], item: string) =>
  list.filter((other) => other !== item);
const hold = (id: string, account: string | null) => {
  const { [id]: _old, ...rest } = holds;
  holds = account ? { ...rest, [id]: account } : rest;
  if (account && !had.some(([m, a]) => m === id && a === account))
    had = [...had, [id, account]];
};
const setRecord = (id: string, record: AccountRecord | undefined) => {
  const { [id]: _old, ...rest } = records;
  records = record ? { ...rest, [id]: record } : rest;
};
const endSessions = (id: string) => {
  sessions = sessions.filter((s) => s.member !== id);
};
const dropToken = (id: string) => {
  const { [id]: _old, ...rest } = tokens;
  tokens = rest;
};
const saveSignIn = (id: string, person: Person) => {
  const account = accountOf(person);
  tokens = { ...tokens, [id]: account };
  setRecord(id, afterSignIn({ record: records[id], account, issuer, now: 1 }));
  hold(id, account);
  out = without(out, id);
  mustSignIn = without(mustSignIn, id);
};
const signInAs = (id: string, person: Person, what: "email" | "make") => {
  last = {
    what: holds[id] === accountOf(person) ? "account" : what,
    person,
    member: id,
    before: memberOf(id),
    exempt: records[id]?.exempt ?? false,
    held: holds[id] ?? null,
    out: out.includes(id),
  };
  saveSignIn(id, person);
  if (!sessions.some((s) => s.member === id && s.person === person))
    sessions = [...sessions, { member: id, person }];
};
const room = () => members.length < SEATS && made < MAX_MADE;
const make = (person: Person, emailKey: Address | null) => {
  const id = `m${made}`;
  made = made + 1;
  members = [
    ...members,
    { id, role: "member", nameKey: nameOf(person), emailKey },
  ];
  return id;
};

// A person signs in at the provider. They can write any address there; the
// provider calls it verified only when it is theirs, and the office drops any
// other ("none").
export const signIn = (person: Person, verified: Address | "none") => {
  if (verified !== "none" && mailbox[verified] !== person) return;
  const seat = { person, address: verified === "none" ? null : verified };
  const found = who(seat);
  const result = settleCallback({
    purpose: { kind: "sign-in" },
    usedProviderHash: issuer,
    providerHash: issuer,
    entry: entryOf([], rules()),
    who: found,
    sessionMember: null,
  });
  if (result.do !== "sign-in" && result.do !== "newcomer") return;
  if (!step(true)) return;
  if (result.do === "sign-in") signInAs(result.member, person, "email");
  else if (decideNewcomer({ who: found, rules: rules() }) === "make")
    seats = [...seats, seat];
  else card = { who: found, person };
};
// The seat call answers. The office decides again in the step that makes them.
export const seatAnswer = (index: 0 | 1, granted: boolean) => {
  const seat = seats[index];
  if (!seat || !step(true)) return;
  seats = seats.filter((_, i) => i !== index);
  if (!granted || !room()) return;
  const found = who(seat);
  if (found.kind === "member") signInAs(found.id, seat.person, "email");
  else if (decideNewcomer({ who: found, rules: rules() }) !== "make")
    card = { who: found, person: seat.person };
  else {
    const id = `m${made}`;
    signInAs(id, seat.person, "make");
    make(seat.person, seat.address);
  }
};
// A member who is signed in connects the account of the person at the browser.
export const connect = (person: Person, id: Id) => {
  if (!sessions.some((s) => s.member === id && s.person === person)) return;
  const decided = decideConnect({
    account: accountOf(person),
    issuer,
    entry: entryOf([], rules()),
    usedProviderHash: issuer,
    providerHash: issuer,
    who: who({ person, address: null }),
    sessionMember: standing(id) === "open" ? id : null,
    record: records[id],
  });
  if (decided.ok && step(true)) saveSignIn(id, person);
};
// A link of the office: the member themself, with no account in the office.
export const useLink = (id: "m0" | "m1") => {
  const person: Person = id === "m0" ? "olga" : "anna";
  if (!memberOf(id) || records[id]?.account || standing(id) !== "open") return;
  if (sessions.some((s) => s.member === id && s.person === person)) return;
  if (step(true)) sessions = [...sessions, { member: id, person }];
};

// ---- At the provider ----
export const itMovesAddress = () => {
  if (mailbox["anna@"] === "nora" || !step(true)) return;
  mailbox = { ...mailbox, "anna@": "nora" };
};
export const newIssuer = () => {
  if (NEW_ISSUER && issuer === "one" && step(true)) issuer = "two";
};
// The check's answer for a person who left.
export const checkRefuses = (id: Id) => {
  const record = records[id];
  if (!record?.account || record.refused || record.issuer !== issuer) return;
  if (!memberOf(id) || !tokens[id] || !step(true)) return;
  setRecord(id, afterRefusal(record));
  endSessions(id);
  out = [...without(out, id), id].sort();
};

// ---- An owner ----
export const disconnect = (id: Id) => {
  if (!records[id]?.account || !memberOf(id) || !step(true)) return;
  setRecord(id, afterDisconnect(records[id]));
  dropToken(id);
  hold(id, null);
  mustSignIn = without(mustSignIn, id);
};
export const revoke = (id: Id) => {
  if (!memberOf(id) || !step(true)) return;
  endSessions(id);
  members = members.map((m) => (m.id === id ? { ...m, emailKey: null } : m));
  setRecord(id, afterDisconnect(records[id]));
  dropToken(id);
  hold(id, null);
  mustSignIn = without(mustSignIn, id);
};
export const exempt = (id: Id) => {
  if (!memberOf(id) || records[id]?.exempt || !step(true)) return;
  setRecord(id, afterExempt(records[id], 1));
  dropToken(id);
  hold(id, null);
  out = without(out, id);
  mustSignIn = without(mustSignIn, id);
};
// The card: connect the account to the member it names, or make a new member.
export const cardConnects = () => {
  if (!card || !ownerMayConnect({ who: card.who, issuer, members, records }))
    return;
  const { id } = card.who as { id: string };
  const account = accountOf(card.person);
  const taken = Object.values(records).some((r) => r.account === account);
  if (taken || !step(true)) return;
  last = {
    what: "card",
    person: card.person,
    member: id,
    before: memberOf(id),
    exempt: records[id]?.exempt ?? false,
    held: holds[id] ?? null,
    out: out.includes(id),
  };
  setRecord(id, afterOwnerConnects({ record: records[id], account, issuer }));
  dropToken(id);
  hold(id, account);
  mustSignIn = [...without(mustSignIn, id), id].sort();
  banned = without(banned, account);
  card = null;
};
export const cardCreates = () => {
  if (!card || !room()) return;
  const { person } = card;
  const account = accountOf(person);
  const holder = Object.keys(records).find(
    (id) => records[id].account === account,
  );
  if ((holder && memberOf(holder)) || !step(true)) return;
  for (const { id } of removed)
    if (accountsOf(records[id]).includes(account))
      setRecord(id, afterAccountLeaves(records[id], account));
  if (holder) hold(holder, null);
  purged = purged.filter((a) => a !== account);
  const id = make(person, null);
  setRecord(id, afterOwnerConnects({ record: undefined, account, issuer }));
  hold(id, account);
  mustSignIn = [...mustSignIn, id].sort();
  banned = without(banned, account);
  card = null;
};
export const autoEnds = () => {
  if (AUTO_ENDS && auto && step(true)) auto = false;
};
export const setRole = (id: Id, role: "owner" | "member") => {
  const member = memberOf(id);
  if (!ROLES || !member || member.role === role) return;
  const another = members.some((m) => m.role === "owner" && m.id !== id);
  if ((role === "member" && !another) || !step(true)) return;
  members = members.map((m) => (m.id === id ? { ...m, role } : m));
};
export const addTyped = (address: Address) => {
  if (!TYPED || !room()) return;
  if (members.some((m) => m.emailKey === address) || !step(true)) return;
  make("mallory", address);
};
// The files of a delete: the refresh token, then the member's record. When it
// stops between them, a second delete starts again with the token. The
// account's record stays. The server drops the token in the synchronous block
// that removes the record: a sign-in while the delete waits for the bridges
// would leave a token, and a restore would then open the member.
export const remove = (id: Id, ends: boolean) => {
  const member = memberOf(id);
  if (!REMOVALS || id === "m0" || !member || !step(true)) return;
  dropToken(id);
  if (!ends) return;
  members = members.filter((m) => m.id !== id);
  removed = [...removed, { ...member, emailKey: null }];
  endSessions(id);
  mustSignIn = without(mustSignIn, id);
  const inOffice = members.map((m) => holds[m.id]);
  for (const [m, account] of had)
    if (m === id && !inOffice.includes(account))
      banned = [...without(banned, account), account].sort();
};
export const restore = (id: Id) => {
  const member = removed.find((m) => m.id === id);
  if (!member || members.length >= SEATS || !step(true)) return;
  removed = removed.filter((m) => m.id !== id);
  members = [...members, member];
  if (holds[id]) mustSignIn = [...mustSignIn, id].sort();
  for (const [m, account] of had)
    if (m === id) banned = without(banned, account);
};
export const purge = (id: Id) => {
  const member = removed.find((m) => m.id === id);
  if (!member || !step(true)) return;
  for (const account of accountsOf(records[id]))
    if (!purged.includes(account)) purged = [...purged, account];
  setRecord(id, undefined);
  hold(id, null);
  out = without(out, id);
  removed = removed.filter((m) => m.id !== id);
};

// ---- The rules ----

const live = (ids: string[]) => ids.filter((id) => memberOf(id));

// The email rule. It speaks about the member as they were just before.
const byEmail = () => (last?.what === "email" ? last : null);
export const emailOnlyTheirs = (): boolean =>
  !byEmail()?.before ||
  (byEmail()!.before!.emailKey !== null &&
    mailbox[byEmail()!.before!.emailKey as Address] === last!.person);
export const emailNeverOwner = (): boolean =>
  byEmail()?.before?.role !== "owner";
// An account of the present provider, or the mark, is never replaced.
export const emailNeverReplaces = (): boolean =>
  !byEmail() || (!last!.exempt && !last!.held?.startsWith(`${issuer} `));
// The one who left keeps their agents, tokens and schedules closed, also when
// IT gives their address to a new person.
export const emailNeverRefused = (): boolean => !byEmail()?.out;

// On the card, an owner connects a member who is in the office, is no owner,
// and has no account of the present provider, or a refused one.
export const cardConnectsOnly = (): boolean =>
  last?.what !== "card" ||
  (last.before?.role === "member" &&
    (last.out || !last.held?.startsWith(`${issuer} `)));

// Refused by the provider: closed until a sign-in with the account or the mark.
// A disconnect, a revoke, a new provider, a delete and a restore end nothing.
export const refusedStaysOut = (): boolean =>
  live(out).every((id) => standing(id) !== "open");
// An owner connected or restored them, and nobody showed the account yet.
export const holdUntilSignIn = (): boolean =>
  live(mustSignIn).every((id) => standing(id) !== "open");
// Whom an owner removed, only an owner lets in again.
export const removedStaysOut = (): boolean =>
  !last || last.what === "card" || !banned.includes(accountOf(last.person));

// The records say what was done, and nothing else.
export const recordsAreRight = (): boolean =>
  Object.keys({ ...holds, ...records }).every(
    (id) =>
      (records[id]?.account ?? null) === (holds[id] ?? null) &&
      !(records[id]?.exempt && records[id].account),
  );
// Two first sign-ins of one person at once make one member.
export const oneHolder = (): boolean =>
  new Set(Object.values(holds)).size === Object.values(holds).length;
// The office makes no second Anna: the owners decide. A removed member keeps
// their name for the 30 days.
export const namesakeAsks = (): boolean =>
  last?.what !== "make" ||
  ![...members, ...removed].some(
    (m) => m.id !== last!.member && m.nameKey === nameOf(last!.person),
  );
// An address names one member.
export const oneAddress = (): boolean =>
  members.every(
    (m) =>
      m.emailKey === null ||
      !members.some((other) => other !== m && other.emailKey === m.emailKey),
  );
export const autoOnly = (): boolean => last?.what !== "make" || auto;
