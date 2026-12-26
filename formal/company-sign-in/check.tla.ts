// Company sign-in, the check and the pause of one member, Anna: the shipped
// decisions of server/company-sign-in/rules.ts with each write, each answer of
// the provider and each restart as a step of its own. A write can fail.
// mem is what the office knows, disk what it finds after a restart.
// "Ghost" marks what the steps write down only for the rules: what the provider
// and the owners really did, apart from what rules.ts made of it.
import {
  afterDisconnect,
  afterExempt,
  afterGood,
  afterRefusal,
  afterSignIn,
  entryOf,
  HOLD_AFTER_MS,
  mayCheck,
  mayUse,
  settleCallback,
  settleCheck,
  standingOf,
  type AccountRecord,
  type CheckAnswer,
  type CompanyRules,
  type StoredToken,
  type WayIn,
} from "../../server/company-sign-in/rules.ts";

const MAX_TICKS: number = 3; // of 12 hours
const RESTARTS: number = 1;
const FAILED_WRITES: number = 1;
const SIGN_INS: number = 1;
const CHECKS: number = 2;
const SWITCHES: number = 0; // the switch, each way
const NEW_CLIENTS: number = 0;
const OWNER_ACTS: number = 0; // disconnect, revoke, mark
const ADMIN_LINKS: number = 0;
const REQUESTS: number = 0; // requests that wait between "allowed" and the write
const ONLY_COMPANY: boolean = false; // the second switch
const DAMAGE: boolean = false; // links.json cannot be read, or an old backup

type Part = "token" | "record" | "session" | "ways";
type Office = {
  record: AccountRecord | null;
  token: StoredToken | null;
  // Sessions of Anna's browsers, and one that began with an admin socket link.
  sessions: number[];
  adminSession: boolean;
  // Made by Anna: an unused link for another device, and an API token.
  link: boolean;
  apiToken: boolean;
};

const ACCOUNT = "acc-anna";
const TICK = HOLD_AFTER_MS / 2;
const first: Office = {
  record: afterSignIn({
    record: undefined,
    account: ACCOUNT,
    issuer: "idp",
    now: 0,
  }),
  token: { token: "t0", account: ACCOUNT, clientKey: "c0" },
  sessions: [0],
  adminSession: false,
  link: false,
  apiToken: true,
};
let mem: Office = first;
let disk: Office = first;
// Writes that the current action still has to do. The server does them without
// an await, so only a failed write or a restart comes between them.
let writes: Part[] = [];
// A sign-in shows its session only when every write before it is saved; the
// other actions change the memory first.
let signingIn: Office | null = null;
let unreadable = false;
let ticks = 0;
let rules: CompanyRules = {
  on: true,
  onlyCompany: ONLY_COMPANY,
  issuer: "idp",
  clientKey: "c0",
  allowedGroups: ["users"],
  ownersGroup: null,
  autoMembers: false,
};
// At the provider.
let person = { active: true, inGroup: true };
let valid: string[] = ["t0"]; // refresh tokens that still work
let minted = 0;
// A check that waits for its answer, and a sign-in that came back.
// Ghost in it: whether Anna might enter then, and the sign-ins before it.
let check: {
  sent: StoredToken;
  answer: CheckAnswer;
  fine: boolean;
  signIns: number;
} | null = null;
let exchange: { token: StoredToken; groups: string[] } | null = null;
// A request of Anna's that was allowed and did not write yet.
let request: "link" | "api-token" | null = null;
let adminLink = false;
let count = {
  restarts: 0,
  failed: 0,
  signIns: 0,
  checks: 0,
  switches: 0,
  clients: 0,
  acts: 0,
  links: 0,
  requests: 0,
  lostRefusals: 0, // ghost: a restart came before a refusal was saved
};

// Ghost: what is true of Anna. It is as good as saved when the record is.
type Facts = {
  refused: boolean; // the last word of the provider, a sign-in or an owner
  connected: boolean;
  mark: boolean;
  okAt: number; // the last good answer
  mustSignIn: boolean; // a backup came back: no refresh token
};
let fact: Facts = {
  refused: false,
  connected: true,
  mark: false,
  okAt: 0,
  mustSignIn: false,
};
let savedFact: Facts = fact;
let goneAt: number | null = null; // since when the provider would say no
let signIns = 0; // sign-ins whose refresh token is saved
let sessionsMade = 0;
let ending: number[] = []; // sessions that a refusal or a revoke ends
let ended: number[] = []; // the same, when that is saved
let adminIn = false; // Anna came in with an admin socket link
let lostAnswer = false;
let wrong = false; // a check refused Anna, who might enter
let madeWhileClosed = false;
let letIn = false; // signed in without the group

const now = () => ticks * TICK;
const bump = (key: keyof typeof count) => {
  count = { ...count, [key]: count[key] + 1 };
};
const standing = () =>
  standingOf({
    record: mem.record ?? undefined,
    stored: mem.token,
    rules,
    unreadable,
    now: now(),
  });
// What a way in answers now, for the steps and for the rules.
const opens = (way: WayIn, fromAdminSocket = false) =>
  mayUse({
    way,
    standing: standing(),
    record: mem.record ?? undefined,
    rules,
    fromAdminSocket,
  });
const idle = () => writes.length === 0;
const groupsNow = () => (person.inGroup ? ["users"] : []);
const mint = (clientKey: string): StoredToken => {
  minted = minted + 1;
  valid = [...valid, `t${minted}`];
  return { token: `t${minted}`, account: ACCOUNT, clientKey };
};
const partOf = (office: Office, part: Part): Partial<Office> =>
  part === "token"
    ? { token: office.token }
    : part === "record"
      ? { record: office.record }
      : part === "session"
        ? { sessions: office.sessions, adminSession: office.adminSession }
        : { link: office.link, apiToken: office.apiToken };
const change = (next: Partial<Office>, order: Part[]) => {
  mem = { ...mem, ...next };
  writes = order;
};
const refuse = () => {
  ending = mem.sessions;
  change({ record: afterRefusal(mem.record!), sessions: [], link: false }, [
    "record",
    "session",
    "ways",
  ]);
};
const learn = (news: Partial<Facts>) => {
  fact = { ...fact, ...news };
};
// Whether the provider lets Anna in now, and since when it does not.
const mayEnter = () => person.active && person.inGroup;
const noteGone = () => {
  goneAt = mayEnter() ? null : (goneAt ?? now());
};

// ---- The disk ----
export const write = (saved: boolean) => {
  const part = writes[0];
  if (!part || (!saved && count.failed === FAILED_WRITES)) return;
  writes = writes.slice(1);
  if (!saved) {
    bump("failed");
    // Nobody is signed in whose account was not saved. What the disk has
    // already stays there: a newer token, or the record of a good sign-in.
    if (signingIn) {
      writes = [];
      signingIn = null;
    }
    return;
  }
  if (signingIn) {
    mem = { ...mem, ...partOf(signingIn, part) };
    if (part === "token") {
      signIns = signIns + 1;
      // The provider let Anna in just now, so the hold may end here already.
      fact = { ...fact, mustSignIn: false };
      savedFact = { ...savedFact, mustSignIn: false };
    }
    if (part === "record")
      fact = {
        refused: false,
        connected: true,
        mark: false,
        okAt: now(),
        mustSignIn: false,
      };
  }
  disk = { ...disk, ...partOf(mem, part) };
  if (part === "record") savedFact = fact;
  if (part === "session" || (part === "record" && fact.refused)) {
    ended = [...ended, ...ending.filter((id) => !ended.includes(id))];
    ending = [];
  }
  if (writes.length === 0) signingIn = null;
};
// The timer finds a refusal that is not saved.
export const writeAgain = () => {
  if (!idle() || !mem.record?.refused || disk.record?.refused) return;
  writes = ["record", "session", "ways"];
};
export const restart = () => {
  if (count.restarts === RESTARTS) return;
  bump("restarts");
  const { refused } = disk.record ?? {};
  // Ends them again: the stop can have come before they were saved.
  mem = refused ? { ...disk, sessions: [], link: false } : disk;
  if (fact.refused && !savedFact.refused) bump("lostRefusals");
  fact = savedFact;
  ending = [];
  adminIn = false;
  writes = refused ? ["session", "ways"] : [];
  signingIn = null;
  check = null;
  exchange = null;
  request = null;
};

// ---- Time and the provider ----
// A call to the provider ends within seconds, so none waits for 12 hours.
export const tick = () => {
  if (idle() && !check && !exchange && ticks < MAX_TICKS) ticks = ticks + 1;
};
export const itRemoves = () => {
  if (!person.active) return;
  person = { ...person, active: false };
  valid = [];
  noteGone();
};
export const itChangesGroup = () => {
  person = { ...person, inGroup: !person.inGroup };
  noteGone();
};

// ---- The check ----
// The provider answers with what it knows now; the answer arrives later.
export const checkSent = () => {
  const { record, token } = mem;
  if (!idle() || check || count.checks === CHECKS) return;
  if (!mayCheck({ record: record ?? undefined, stored: token, rules })) return;
  bump("checks");
  const ghost = { fine: mayEnter(), signIns };
  if (!person.active || !valid.includes(token!.token)) {
    check = { sent: token!, answer: { kind: "refused" }, ...ghost };
    return;
  }
  valid = valid.filter((t) => t !== token!.token);
  const next = mint(token!.clientKey);
  check = {
    sent: token!,
    answer: { kind: "tokens", refreshToken: next.token, groups: groupsNow() },
    ...ghost,
  };
};
export const checkAnswers = (arrives: boolean) => {
  if (!check || !idle()) return;
  const { sent, fine } = check;
  const answer: CheckAnswer = arrives ? check.answer : { kind: "unknown" };
  // An answer is news only about the account, the client and the sign-in that
  // it was asked for, and it never ends a refusal.
  const news =
    arrives &&
    rules.on &&
    fact.connected &&
    !fact.refused &&
    sent.clientKey === rules.clientKey &&
    check.signIns === signIns;
  const yes = answer.kind === "tokens" && answer.groups.includes("users");
  if (!arrives) lostAnswer = true;
  if (news && yes) learn({ okAt: now() });
  if (news && !yes) {
    learn({ refused: true });
    adminIn = false;
    if (fine) wrong = true;
  }
  check = null;
  const result = settleCheck({
    answer,
    sent,
    stored: mem.token,
    record: mem.record ?? undefined,
    rules,
  });
  if (result.do === "nothing") return;
  if (result.token)
    mem = { ...mem, token: { ...mem.token!, token: result.token } };
  if (result.do === "good")
    change({ record: afterGood(mem.record!, now()) }, ["token", "record"]);
  else if (result.do === "refuse") refuse();
  else if (result.token) writes = ["token"];
};

// ---- A sign-in with the company account ----
export const signInComesBack = () => {
  if (exchange || !person.active || !rules.on || count.signIns === SIGN_INS)
    return;
  bump("signIns");
  exchange = { token: mint(rules.clientKey), groups: groupsNow() };
};
export const signInSettles = () => {
  if (!exchange || !idle() || unreadable) return;
  const { token, groups } = exchange;
  exchange = null;
  const holder = mem.record?.account === ACCOUNT;
  const result = settleCallback({
    purpose: { kind: "sign-in" },
    usedProviderHash: token.clientKey,
    providerHash: rules.on ? rules.clientKey : null,
    entry: entryOf(groups, rules),
    who: holder
      ? { kind: "member", id: "anna", by: "account" }
      : { kind: "new" },
    sessionMember: null,
  });
  if (
    fact.connected &&
    rules.on &&
    token.clientKey === rules.clientKey &&
    !groups.includes("users")
  ) {
    learn({ refused: true });
    adminIn = false;
  }
  if (result.do === "refuse" && !mem.record!.refused) refuse();
  if (result.do !== "sign-in") return;
  if (!groups.includes("users")) letIn = true;
  signingIn = {
    ...mem,
    token,
    record: afterSignIn({
      record: mem.record ?? undefined,
      account: ACCOUNT,
      issuer: "idp",
      now: now(),
    }),
    sessions: [...mem.sessions, sessionsMade + 1],
  };
  sessionsMade = sessionsMade + 1;
  writes = ["token", "record", "session"];
};

// ---- Requests that wait ----
export const requestAllowed = (what: "link" | "api-token") => {
  if (request || count.requests === REQUESTS) return;
  if (mem.sessions.length === 0) return;
  if (!opens("session")) return;
  bump("requests");
  request = what;
};
// The step that writes asks again.
export const requestWrites = () => {
  if (!request || !idle()) return;
  const what = request;
  request = null;
  if (mem.sessions.length === 0 || !opens("session")) return;
  if (what === "link" && !opens("device-link")) return;
  if (closed()) madeWhileClosed = true;
  change(what === "link" ? { link: true } : { apiToken: true }, ["ways"]);
};
export const linkUsed = () => {
  if (!mem.link || !idle() || !opens("device-link")) return;
  if (closed()) madeWhileClosed = true;
  sessionsMade = sessionsMade + 1;
  change({ link: false, sessions: [...mem.sessions, sessionsMade] }, [
    "ways",
    "session",
  ]);
};

// ---- Owners ----
export const switchTo = (on: boolean) => {
  if (rules.on === on || !idle() || count.switches === SWITCHES) return;
  bump("switches");
  rules = { ...rules, on };
};
export const newClient = () => {
  if (!idle() || count.clients === NEW_CLIENTS) return;
  bump("clients");
  rules = { ...rules, clientKey: `c${count.clients}` };
};
const act = () => {
  if (!idle() || unreadable || count.acts === OWNER_ACTS) return false;
  bump("acts");
  return true;
};
export const disconnect = () => {
  if (!mem.record?.account || !act()) return;
  learn({ connected: false, mustSignIn: false });
  change({ record: afterDisconnect(mem.record) ?? null, token: null }, [
    "record",
    "token",
  ]);
};
export const revoke = () => {
  if (!act()) return;
  learn({ connected: false, mustSignIn: false });
  ending = mem.sessions;
  adminIn = false;
  change(
    {
      record: afterDisconnect(mem.record ?? undefined) ?? null,
      token: null,
      sessions: [],
      adminSession: false,
      link: false,
    },
    ["session", "ways", "record", "token"],
  );
};
const marked = () =>
  learn({ refused: false, connected: false, mark: true, mustSignIn: false });
export const exempt = () => {
  if (mem.record?.exempt || !act()) return;
  marked();
  change({ record: afterExempt(mem.record ?? undefined, now()), token: null }, [
    "record",
    "token",
  ]);
};
// The admin socket makes a link, and Anna uses it.
export const adminLinkMade = () => {
  if (adminLink || count.links === ADMIN_LINKS) return;
  bump("links");
  adminLink = true;
};
export const adminLinkUsed = () => {
  if (!adminLink || !idle() || !opens("sign-in-link", true)) return;
  adminLink = false;
  adminIn = true;
  if (!unreadable) marked();
  // The mark cannot be saved while the records cannot be read.
  if (unreadable) change({ adminSession: true }, ["session"]);
  else
    change(
      {
        record: afterExempt(mem.record ?? undefined, now()),
        token: null,
        adminSession: true,
      },
      ["record", "token", "session"],
    );
};

// ---- Damage ----
export const recordsDamaged = () => {
  if (DAMAGE && idle()) unreadable = true;
};
// The backup is the first day's; it holds no refresh token and no session.
export const backupRestored = () => {
  if (!DAMAGE || !idle() || count.restarts === RESTARTS) return;
  bump("restarts");
  disk = { ...first, token: null, sessions: [] };
  mem = disk;
  unreadable = false;
  // The backup knows no refusal and no mark, and has no refresh token.
  fact = {
    refused: false,
    connected: true,
    mark: false,
    okAt: 0,
    mustSignIn: true,
  };
  savedFact = fact;
  adminIn = false;
  check = null;
  exchange = null;
  request = null;
};
export const startsEmpty = () => {
  if (!unreadable || !idle() || !mem.adminSession) return;
  unreadable = false;
  // It forgets who was refused; the page says so.
  learn({ refused: false, connected: false, mark: false, mustSignIn: false });
  change({ record: null, token: null }, ["record", "token"]);
};

// ---- The rules ----

const LINKS: WayIn[] = [
  "sign-in-link",
  "device-link",
  "confirm-link",
  "email-code",
];
const OTHERS: WayIn[] = [
  "session",
  "app-session",
  "terminal",
  "api-token",
  "pairing",
  "pairing-code",
  "schedule",
  "scheduled-message",
  "webhook",
  "chat-bridge",
  "move-code",
  "push",
];
const allShut = (ways: WayIn[], fromAdminSocket = false) =>
  !ways.some((way) => opens(way, fromAdminSocket));
const checked = () => rules.on && fact.connected;
const stale = () =>
  checked() && (fact.mustSignIn || now() - fact.okAt >= HOLD_AFTER_MS);
// What the facts say, never what rules.ts says.
const closed = () => unreadable || fact.refused || stale();

// Refused: nothing opens, also after a disconnect, a revoke or the switch, and
// also for a session from the admin socket.
export const refusedIsOut = (): boolean =>
  !fact.refused ||
  (allShut([...LINKS, ...OTHERS]) && (unreadable || !opens("session", true)));
// Whom the provider lets in no longer has no way in after a day, whatever
// fails: a check, a write, the office itself.
export const goneInADay = (): boolean =>
  goneAt === null ||
  !checked() ||
  now() - goneAt < HOLD_AFTER_MS ||
  allShut([...LINKS, ...OTHERS]);
// Nobody is in for longer than a day on an old answer, or on a backup.
export const heldAfterADay = (): boolean =>
  !stale() || allShut([...LINKS, ...OTHERS]);
// The other direction: nobody is kept out for nothing. A failed write can leave
// a record without its token, which is a hold.
export const openWhenGood = (): boolean =>
  closed() || count.failed > 0 || OTHERS.every((way) => opens(way));
// Links and codes work exactly for the members who sign in without an account.
export const linksWithoutAccount = (): boolean =>
  closed() ||
  count.failed > 0 ||
  (rules.on && (fact.connected || (ONLY_COMPANY && !fact.mark))
    ? allShut(LINKS)
    : LINKS.every((way) => opens(way)));
// Records that cannot be read let nobody in but the admin socket.
export const damageCloses = (): boolean =>
  !unreadable || allShut([...LINKS, ...OTHERS]);
// The admin socket always gets a person in, and they stay in.
export const adminLinkWorks = (): boolean =>
  !adminLink || opens("sign-in-link", true);
export const adminStaysIn = (): boolean =>
  !adminIn || count.failed > 0 || opens("session", true);
// A session that a refusal or a revoke ended never works again, also when a
// restart came before the sessions were saved. Left out: a failed write of the
// sessions, then a sign-in and a restart before the next write.
export const endedStaysEnded = (): boolean =>
  count.failed > 0 ||
  !mem.sessions.some((id) => ended.includes(id)) ||
  !opens("session");
// A request that was allowed before the pause makes nothing after it.
export const nothingMadeWhileClosed = (): boolean => !madeWhileClosed;
// A check refuses only a person whom the provider refuses, unless an answer or
// a write was lost: then the refresh token is spent and the new one unknown.
export const refusedForAReason = (): boolean =>
  !wrong || lostAnswer || count.failed > 0 || count.restarts > 0;
export const signInNeedsGroup = (): boolean => !letIn;
