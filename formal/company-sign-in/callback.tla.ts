// Company sign-in, the way back from the provider: the shipped decisions of
// server/company-sign-in/rules.ts, with two browsers and an attacker.
// Browser v is Anna's, browser a is Mallory's. Mallory has an account at the
// same provider, can open any address in both browsers (a link, a hidden page),
// and knows what their own browser saw: its cookies, states and codes.
// Left out: the signature, the nonce and PKCE (the library checks them; a code
// here brings its account), and the sealing of the cookie (tested).
// "Ghost" marks what the office does not know or does not store: the steps
// write it down for the rules, so a rule never trusts what rules.ts made.
import {
  admitCallback,
  decideConnect,
  decideNewcomer,
  entryOf,
  settleCallback,
  whoIs,
  type AccountRecord,
  type CallbackPurpose,
  type CompanyRules,
  type MemberFacts,
  type PendingFacts,
} from "../../server/company-sign-in/rules.ts";

const MAX_FLOWS: number = 2;
const MAX_CODES: number = 2;
const RESTARTS: number = 0;
const LOGOUTS: number = 0;
const SHARED: number = 0; // the provider knows another person in Anna's browser
const CHANGES: number = 0; // changes of the provider settings
const EXPIRE: boolean = false; // the 10 minutes of a pending sign-in pass
const LINKS: number = 0; // sign-ins with a link of the office
const SIGNED_IN: boolean = false; // both browsers start with a session
const ONE_BROWSER: boolean = false; // nothing happens in Mallory's browser
const CONNECTED: boolean = true; // both members start with their account
const NEWCOMER: boolean = false; // the other person at Anna's browser is new
const SECOND: boolean = false; // Mallory has a second company account

type Browser = "v" | "a";
type Kind = "sign-in" | "connect" | "test";
type Id = 0 | 1 | 2;
type Member = "anna" | "mallory" | "nora";
type Account = "acc-anna" | "acc-mallory" | "acc-nora";
type Session = { id: string; member: Member };
type Flow = {
  by: Browser;
  kind: Kind;
  member: Member | null;
  settings: number;
  boot: number; // the boot whose key sealed the cookie
  at: number; // ghost: the time it started
  pending: PendingFacts;
};
type Code = { account: Account; at: Browser; spent: boolean };
type Waiting = {
  browser: Browser;
  flow: number;
  code: number;
  session: string | null;
  at: number; // ghost: the time of the callback
  outdated: boolean; // ghost: the provider had changed by then
};
type Shown = { account: Account; session: string; settings: number };

const ISSUER = "idp";
const members: MemberFacts[] = [
  { id: "anna", role: "member", nameKey: "anna", emailKey: null },
  { id: "mallory", role: "member", nameKey: "mallory", emailKey: null },
];
const rules: CompanyRules = {
  on: true,
  onlyCompany: false,
  issuer: ISSUER,
  clientKey: "client",
  groupsKey: "g",
  allowedGroups: null,
  ownersGroup: null,
  autoMembers: true,
};
const record = (account: Account | null): AccountRecord => ({
  account,
  issuer: account && ISSUER,
  formerAccounts: [],
  refused: false,
  lastGoodAt: 0,
  exempt: false,
});

let flows: Flow[] = [];
let codes: Code[] = [];
// The flow whose cookie Anna's browser holds. Mallory keeps all of theirs.
let cookie: number | null = null;
let sessions: Record<Browser, Session | null> = {
  v: SIGNED_IN ? { id: "v0", member: "anna" } : null,
  a: SIGNED_IN ? { id: "a0", member: "mallory" } : null,
};
let provider: Record<Browser, Account> = { v: "acc-anna", a: "acc-mallory" };
let accounts: Record<Member, Account | null> = {
  anna: CONNECTED ? "acc-anna" : null,
  mallory: CONNECTED ? "acc-mallory" : null,
  nora: null,
};
let waiting: Waiting | null = null; // for the answer to the code exchange
let shown: Record<Browser, Shown | null> = { v: null, a: null };
let boot = 0;
let settings = 0;
let clock = 0;
let made = 0; // sessions
let count = { logouts: 0, shared: 0, links: 0 };
// Ghost: the last result; null after any other step.
let last: {
  what: "sign-in" | "show" | "connect" | "make";
  browser: Browser;
  flow: number | null;
  code: number | null;
  member: Member;
  account: Account;
  before: Member | null; // who was signed in to the browser
  session: string | null; // and in which session
  had: Account | null; // the member's account before
  settings: number; // the provider settings that the account came with
  late: boolean; // the 10 minutes had passed
} | null = null;

const live = (id: string | null): Session | null =>
  [sessions.v, sessions.a].find((s) => s !== null && s.id === id) ?? null;
const whoHolds = (account: Account) =>
  whoIs({
    account,
    issuer: ISSUER,
    verifiedEmailKey: null,
    nameKey: account,
    members,
    removed: [],
    records: {
      anna: record(accounts.anna),
      mallory: record(accounts.mallory),
      nora: record(accounts.nora),
    },
    removedAccounts: [],
  });
const hash = () => `h${settings}`;
const signIn = (browser: Browser, member: Member) => {
  made = made + 1;
  sessions = { ...sessions, [browser]: { id: `n${made}`, member } };
};

// The wall's link is a GET: Mallory can open it in Anna's browser too. The
// other kinds need a session and the page itself.
export const start = (browser: Browser, kind: Kind) => {
  if (flows.length === MAX_FLOWS || (ONE_BROWSER && browser === "a")) return;
  const session = sessions[browser];
  if (kind !== "sign-in" && !session) return;
  const flow = flows.length;
  const purpose: CallbackPurpose =
    kind === "sign-in" ? { kind } : { kind, session: session!.id };
  last = null;
  flows = [
    ...flows,
    {
      by: browser,
      kind,
      member: session?.member ?? null,
      settings,
      boot,
      at: clock,
      pending: {
        state: `s${flow}`,
        providerHash: hash(),
        purpose,
        expiresAt: clock + 1,
      },
    },
  ];
  if (browser === "v") cookie = flow;
};
// The provider signs in the person it knows in that browser. Mallory can send
// Anna the provider's address of a flow of their own.
export const authorize = (browser: Browser) => {
  if (codes.length === MAX_CODES || flows.length === 0) return;
  if (ONE_BROWSER && browser === "a") return;
  last = null;
  codes = [...codes, { account: provider[browser], at: browser, spent: false }];
};
// The callback address opens in a browser. One person makes the address, from
// what their own browser saw; Mallory can open theirs in either browser.
export const callback = (browser: Browser, flow: Id, code: Id) => {
  if (waiting || flow >= flows.length || code >= codes.length) return;
  const maker = flows[flow].by;
  if (maker !== codes[code].at || (maker === "v" && browser === "a")) return;
  // Mallory's client can send any cookie of their own again.
  const held = browser === "v" ? cookie : flow;
  const sealed = held === null ? null : flows[held];
  const session = sessions[browser]?.id ?? null;
  last = null;
  if (browser === "v") cookie = null;
  const admitted = admitCallback({
    pending: sealed && sealed.boot === boot ? sealed.pending : null,
    state: `s${flow}`,
    session,
    providerHash: hash(),
    now: clock,
  });
  if (!admitted.ok || codes[code].spent) return;
  codes = codes.map((old, i) => (i === code ? { ...old, spent: true } : old));
  const outdated = flows[held!].settings !== settings;
  waiting = { browser, flow: held!, code, session, at: clock, outdated };
};
export const answer = () => {
  if (!waiting) return;
  const { browser, flow, code, at } = waiting;
  const { pending } = flows[flow];
  const account = codes[code].account;
  const session = live(waiting.session);
  const who = whoHolds(account);
  waiting = null;
  last = null;
  const result = settleCallback({
    purpose: pending.purpose,
    usedProviderHash: pending.providerHash,
    providerHash: hash(),
    entry: entryOf([], rules),
    who,
    sessionMember: session?.member ?? null,
  });
  // The seat call is in people.tla.ts; here the member is there at once.
  const makes =
    result.do === "newcomer" && decideNewcomer({ who, rules }) === "make";
  if (!makes && result.do !== "sign-in" && result.do !== "show") return;
  const member = makes
    ? "nora"
    : ((result as { member: string }).member as Member);
  last = {
    what: makes ? "make" : (result.do as "sign-in" | "show"),
    browser,
    flow,
    code,
    member,
    account,
    before: session?.member ?? null,
    session: session?.id ?? null,
    had: accounts[member],
    settings: flows[flow].settings,
    late: at > flows[flow].at,
  };
  if (makes) accounts = { ...accounts, nora: account };
  if (makes || result.do === "sign-in") signIn(browser, member);
  if (result.do === "show")
    shown = {
      ...shown,
      [browser]: { account, session: session!.id, settings },
    };
};
// "Connect this account". The page names the account and the member of the
// session. Anna reads both, and clicks only when both are their own.
export const connect = (browser: Browser) => {
  const seen = shown[browser];
  if (!seen) return;
  const session =
    sessions[browser]?.id === seen.session ? sessions[browser] : null;
  if (
    browser === "v" &&
    (seen.account !== "acc-anna" || session?.member === "mallory")
  )
    return;
  last = null;
  shown = { ...shown, [browser]: null };
  const decided = decideConnect({
    account: seen.account,
    issuer: ISSUER,
    entry: entryOf([], rules),
    usedProviderHash: `h${seen.settings}`,
    providerHash: hash(),
    who: whoHolds(seen.account),
    sessionMember: session?.member ?? null,
    record: session ? record(accounts[session.member]) : undefined,
  });
  if (!decided.ok) return;
  const { member } = session!;
  last = {
    what: "connect",
    browser,
    flow: null,
    code: null,
    member,
    account: seen.account,
    before: member,
    session: session!.id,
    had: accounts[member],
    settings: seen.settings,
    late: false,
  };
  accounts = { ...accounts, [member]: seen.account };
};

// A link of the office signs in too, and leaves the pending cookie. On a shared
// computer Mallory uses their own link in Anna's browser.
export const useLink = (browser: Browser, member: Member) => {
  if (count.links === LINKS || sessions[browser]) return;
  if (member === "nora" || (browser === "a" && member === "anna")) return;
  count = { ...count, links: count.links + 1 };
  last = null;
  signIn(browser, member);
};
export const logout = (browser: Browser) => {
  if (count.logouts === LOGOUTS || !sessions[browser]) return;
  count = { ...count, logouts: count.logouts + 1 };
  last = null;
  sessions = { ...sessions, [browser]: null };
};
export const restart = () => {
  if (boot === RESTARTS) return;
  boot = boot + 1;
  waiting = null;
  shown = { v: null, a: null };
  last = null;
};
export const shareComputer = () => {
  if (count.shared === SHARED) return;
  count = { ...count, shared: count.shared + 1 };
  last = null;
  provider = { ...provider, v: NEWCOMER ? "acc-nora" : "acc-mallory" };
};
export const secondAccount = () => {
  if (!SECOND || provider.a === "acc-nora") return;
  last = null;
  provider = { ...provider, a: "acc-nora" };
};
export const changeProvider = () => {
  if (settings === CHANGES) return;
  settings = settings + 1;
  last = null;
};
export const tenMinutes = () => {
  if (!EXPIRE || clock === 1) return;
  clock = 1;
  last = null;
};

// ---- The rules ----

const lastFlow = () => (last && last.flow !== null ? flows[last.flow] : null);

// A link or a callback from Mallory brings nothing into Anna's browser: an
// account comes in only where its own person was at the provider. Assumed: the
// provider's own session in Anna's browser is Anna's (README.md).
export const ownBrowser = (): boolean =>
  !last || last.code === null || codes[last.code].at === last.browser;
// A sign-in opens only the member who holds the account already.
export const holderOnly = (): boolean =>
  last?.what !== "sign-in" || last.had === last.account;
// Nobody's session gives way to another person's without a question.
export const noSwap = (): boolean =>
  (last?.what !== "sign-in" && last?.what !== "make") ||
  last.before === null ||
  last.before === last.member;
// Connect and Test end in the session that started them.
export const sameSession = (): boolean => {
  const purpose = lastFlow()?.pending.purpose;
  if (!purpose || purpose.kind === "sign-in") return true;
  return purpose.session === last!.session;
};
// Nothing comes from a provider that the office no longer uses.
export const sameSettings = (): boolean => !last || last.settings === settings;
export const noCallAfterChange = (): boolean => !waiting?.outdated;
export const inTime = (): boolean => !last?.late;
// Connect never replaces an account in silence.
export const neverReplaced = (): boolean =>
  last?.what !== "connect" || last.had === null || last.had === last.account;
export const oneHolder = (): boolean =>
  accounts.anna === null || accounts.anna !== accounts.mallory;
// Each keeps their own account, whatever the other one sends.
export const ownAccount = (): boolean =>
  accounts.anna !== "acc-mallory" && accounts.mallory !== "acc-anna";
