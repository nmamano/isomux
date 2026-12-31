// Sign-in by email: the real address route (server/routes/handlers/member-email.ts), the real job of the sign-in wall
// (server/mail/email-sign-in.ts) and the real links, codes and sessions of server/auth.ts, with a restart that reads the files again.
// The TLA+ original is formal/sign-in/SignInEmail.tla.
import {
  _testResetState,
  acceptEmailCode,
  acceptInvite,
  ADMIN_CLI_CREATED_BY,
  confirmEmailInvite,
  INVITE_TTL_MS,
  isSessionHashLive,
  mintInvite,
  peekInvite,
  revokeSessionByPrefix,
  sessionPrefixOfHash,
} from "../../../server/auth.ts";
import { inviteIdentityConflict } from "../../../server/auth-middleware.ts";
import { credentialHash } from "../../../server/device-pairing.ts";
import {
  newPendingValue,
  pendingHashOf,
} from "../../../server/email-code-cookie.ts";
import { emailCodeOf } from "../../../server/mail/email-code.ts";
import { runEmailSignInJob } from "../../../server/mail/email-sign-in.ts";
import { saveEmailSignIn } from "../../../server/mail/email-sign-in-settings.ts";
import { outbox } from "../../../server/mail/mail-send.ts";
import {
  _testResetMemberEmails,
  getMemberEmail,
} from "../../../server/mail/member-emails.ts";
import { memberEmailHandlers } from "../../../server/routes/handlers/member-email.ts";
import {
  _testResetUsers,
  claimUser,
  createMember,
  getUserByName,
} from "../../../server/users.ts";
import { modelClock } from "../stand-ins/clock.ts";

// The configuration.
const MAX_STEPS: number = 7;
const MAX_LINKS: number = 2;
const MAX_SESSIONS: number = 2;
const MAX_BROWSERS: number = 2;
const ADDRESSES: string = "a1 a2";
const OWNER_LINKS: boolean = false;
const OLGA_HAS_EMAIL: boolean = false;
const RESTART: boolean = false;

type Member = "olga" | "max";
type Address = "a1" | "a2";
type Slot = 0 | 1 | 2;
type Browser = 0 | 1;
// The search gives a step only values of one kind, so the browsers have names here.
type Named = "b0" | "b1";
const browserAt = <T extends string>(at: T | Named) =>
  at === "b0" ? 0 : at === "b1" ? 1 : (at as T);
type Link = {
  raw: string;
  of: Member;
  kind: "owner" | "confirm" | "email";
  bound: string;
  mailed: string;
  asker: number;
  boot: number;
};
const OLGA = claimUser("olga", { role: "owner" }).id;
const MAX = (
  createMember("max", { role: "member" }) as { user: { id: string } }
).user.id;
saveEmailSignIn({ enabled: true, notifyUnknown: false });
const idOf = (who: Member) => (who === "olga" ? OLGA : MAX);
const route = memberEmailHandlers({
  userIdForUsername: (name) => getUserByName(name)?.id ?? null,
  officeName: () => "office",
  invitesChanged: () => {},
  unknownEmailCardKeyFor: () => null,
  hosted: () => false,
});

let steps = 0;
let boots = 0;
let links: Link[] = [];
let sessions: { raw: string; of: Member }[] = [];
// Each browser: its session cookie, the cookie of its last email request, and its member.
let browsers: { cookie: string; pending: string; of: Member | "" }[] = [];
// The mail jobs that wait, in the order of the queue.
let jobs: { address: Address; pendingHash: string; asker: number }[] = [];
// What the owners set last, and if a confirmation came since.
let set: Record<Member, { address: string; confirmed: boolean }> = {
  olga: { address: "", confirmed: false },
  max: { address: "", confirmed: false },
};
let signedIn: Member[] = [];
let accepted: string[] = [];
let confirmedOnly: string[] = [];
let replaced: string[] = [];
let killed: string[] = [];
let faults = {
  linkTwice: false,
  confirmTwice: false,
  replaced: false,
  bound: false,
  addressChange: false,
  otherAddress: false,
  notMailed: false,
  unmatched: false,
  wallRowAsLink: false,
  swap: false,
  confirmMadeSession: false,
  otherBrowser: false,
  afterRestart: false,
};
let seen = {
  olgaSignedIn: false,
  code: "",
  backAndForth: 0,
  confirmBrowser: false,
  confirmOnly: false,
  wallConfirmed: false,
};

const isLive = (raw: string) =>
  raw !== "" && isSessionHashLive(credentialHash(raw));
const memberOf = (browser: number): Member | "" => {
  const { cookie } = browsers[browser];
  return isLive(cookie)
    ? sessions.find((session) => session.raw === cookie)!.of
    : "";
};
const step = async (allowed: boolean, make: () => Promise<boolean | void>) => {
  if (steps === MAX_STEPS || !allowed) return;
  const before = modelClock.now;
  modelClock.now = 1000 + steps;
  if ((await make()) !== false) steps = steps + 1;
  else modelClock.now = before; // a refused step leaves nothing behind
};
const newLink = (link: Link) => {
  replaced = [
    ...replaced,
    ...links
      .filter(
        (old) =>
          old.of === link.of &&
          old.kind === link.kind &&
          !replaced.includes(old.raw),
      )
      .map((old) => old.raw),
  ];
  links = [...links, link];
};
const isConfirmed = (who: Member) =>
  (getMemberEmail(idOf(who))?.confirmedAt ?? null) !== null;

// A member with a new address: an owner sets it (any owner, at any time).
const ghostSet = (who: Member, address: string) => {
  killed = [
    ...killed,
    ...links
      .filter(
        (link) =>
          link.of === who &&
          link.bound !== "" &&
          link.bound !== address &&
          !killed.includes(link.raw),
      )
      .map((link) => link.raw),
  ];
  set = { ...set, [who]: { address, confirmed: false } };
};
const call = (operation: string, who: Member, body: unknown) =>
  route[operation]({
    params: { username: who },
    body,
    identity: { userId: OLGA },
    callerSessionIdHash: null,
  } as never) as Promise<{ status?: number }>;
export const setEmail = (who: Member, address: Address) =>
  step(
    ADDRESSES.includes(address) &&
      (who === "max" || OLGA_HAS_EMAIL) &&
      links.length < MAX_LINKS,
    async () => {
      if (getMemberEmail(idOf(who))?.email === address + "@x.org") return false;
      const before = outbox.mails.length;
      await call("memberEmail.set", who, { email: address + "@x.org" });
      if (getMemberEmail(idOf(who))?.email !== address + "@x.org") return false;
      ghostSet(who, address);
      const mail = outbox.mails[before];
      if (mail)
        newLink({
          raw: mail.token,
          of: who,
          kind: "confirm",
          bound: address,
          mailed: mail.to.split("@")[0],
          asker: -1,
          boot: boots,
        });
      outbox.mails = [];
      if (who === "max")
        seen = {
          ...seen,
          backAndForth:
            address === (seen.backAndForth === 1 ? "a2" : "a1")
              ? Math.min(3, seen.backAndForth + 1)
              : seen.backAndForth,
        };
    },
  );
export const removeEmail = (who: Member) =>
  step(getMemberEmail(idOf(who)) !== null, async () => {
    await call("memberEmail.remove", who, undefined);
    ghostSet(who, "");
  });

const mintOwner = async (
  who: Member,
  createdBy: string,
  caller: string | null,
) => {
  const made = await mintInvite({
    userId: idOf(who),
    kind: "owner",
    createdBy,
    ttlMs: INVITE_TTL_MS,
    callerSessionIdHash: caller,
  });
  if (!made.ok) return null;
  const bound =
    "addressHash" in made.invite && made.invite.addressHash
      ? set[who].address
      : "";
  return {
    raw: made.rawToken,
    of: who,
    kind: "owner" as const,
    bound,
    mailed: "",
    asker: -1,
    boot: boots,
  };
};
const signedInWith = (
  raw: string,
  of: Member,
  browser: number | "none" | "new",
) => {
  sessions = [...sessions, { raw, of }];
  if (!signedIn.includes(of)) signedIn = [...signedIn, of];
  if (browser === "new")
    browsers = [...browsers, { cookie: raw, pending: "", of }];
  else if (browser !== "none")
    browsers = browsers.map((old, index) =>
      index === browser ? { ...old, cookie: raw, of } : old,
    );
};
// The owner's first sign-in, by a link of the office's own command line.
export const ownerSignsIn = () =>
  step(
    !signedIn.includes("olga") &&
      browsers.length < MAX_BROWSERS &&
      sessions.length < MAX_SESSIONS,
    async () => {
      const link = await mintOwner("olga", ADMIN_CLI_CREATED_BY, null);
      if (!link) return false;
      const result = await acceptInvite(link.raw, { userAgent: null });
      if (!result.ok) return false;
      signedInWith(result.rawSessionId, "olga", "new");
    },
  );
export const mintOwnerLink = (by: Slot, who: Member) =>
  step(
    OWNER_LINKS &&
      links.length < MAX_LINKS &&
      sessions[by]?.of === "olga" &&
      isLive(sessions[by].raw),
    async () => {
      const link = await mintOwner(
        who,
        "olga",
        credentialHash(sessions[by].raw),
      );
      if (!link) return false;
      newLink(link);
    },
  );
export const revokeSession = (which: Slot) =>
  step(
    sessions[which] !== undefined && isLive(sessions[which].raw),
    async () => {
      await revokeSessionByPrefix(
        sessionPrefixOfHash(credentialHash(sessions[which].raw))!,
      );
    },
  );

// The email field of the sign-in page (handleEmailLinkRequest): a new cookie for the browser, and a job.
export const askForMail = (address: Address, at: "new" | Named) => {
  const where = browserAt<"new">(at as "new" | Named);
  return step(
    ADDRESSES.includes(address) &&
      jobs.length < 2 &&
      (where === "new"
        ? browsers.length < MAX_BROWSERS
        : browsers[where] !== undefined),
    async () => {
      const pending = newPendingValue();
      const asker = where === "new" ? browsers.length : where;
      browsers =
        where === "new"
          ? [...browsers, { cookie: "", pending, of: "" }]
          : browsers.map((old, index) =>
              index === where ? { ...old, pending } : old,
            );
      jobs = [...jobs, { address, pendingHash: pendingHashOf(pending), asker }];
    },
  );
};
export const runJob = async () => {
  if (steps === MAX_STEPS || jobs.length === 0 || links.length === MAX_LINKS)
    return;
  const [job, ...rest] = jobs;
  modelClock.now = 1000 + steps;
  const who =
    getMemberEmail(MAX)?.email === job.address + "@x.org" ? "max" : "olga";
  const wasConfirmed = isConfirmed(who);
  await runEmailSignInJob(
    job.address + "@x.org",
    "office",
    job.pendingHash,
    () => true,
  );
  jobs = rest;
  const mail = outbox.mails[0];
  outbox.mails = [];
  if (!mail) return;
  newLink({
    raw: mail.token,
    of: who,
    kind: "email",
    bound: job.address,
    mailed: mail.to.split("@")[0],
    asker: job.asker,
    boot: boots,
  });
  seen = { ...seen, wallConfirmed: seen.wallConfirmed || wasConfirmed };
  steps = steps + 1;
};
// The memory of the server goes: the codes and the jobs that wait. The files stay.
export const restart = () =>
  step(RESTART && boots === 0, async () => {
    _testResetState();
    _testResetUsers();
    _testResetMemberEmails();
    jobs = [];
    boots = boots + 1;
  });

// What a use of a link or a code breaks. `made`: it made a session.
const used = (
  link: Link,
  browser: number,
  was: Member | "",
  confirmsNow: boolean,
) => {
  const now = set[link.of];
  faults = {
    ...faults,
    replaced: faults.replaced || replaced.includes(link.raw),
    bound: faults.bound || (link.bound !== "" && now.address !== link.bound),
    addressChange: faults.addressChange || killed.includes(link.raw),
    swap: faults.swap || (browser >= 0 && was !== "" && was !== link.of),
    otherAddress:
      faults.otherAddress || (confirmsNow && now.address !== link.bound),
    notMailed: faults.notMailed || (confirmsNow && link.mailed !== link.bound),
  };
  if (confirmsNow && now.address === link.bound)
    set = { ...set, [link.of]: { ...now, confirmed: true } };
};
// A press of Accept on the page of a link (server/auth-middleware.ts handleAccept).
export const accept = (which: Slot, at: "none" | "new" | Named) => {
  const where = browserAt<"none" | "new">(at as "none" | "new" | Named);
  return step(
    links[which] !== undefined &&
      (where !== "new" || browsers.length < MAX_BROWSERS),
    async () => {
      const link = links[which];
      if (typeof where === "number" && !browsers[where]) return false;
      const at = typeof where === "number" ? where : -1;
      const was = at >= 0 ? memberOf(at) : "";
      // A browser keeps one member: a signed-out one that takes another member's link counts as new.
      if (at >= 0 && was === "" && browsers[at].of !== link.of) return false;
      const peek = peekInvite(link.raw);
      const before = isConfirmed(link.of);
      if (!("error" in peek) && peek.confirm && was !== "") {
        if (!(await confirmEmailInvite(link.raw, idOf(was))).ok) return false;
        used(link, at, was, true);
        faults = {
          ...faults,
          confirmTwice:
            faults.confirmTwice ||
            accepted.includes(link.raw) ||
            confirmedOnly.includes(link.raw),
        };
        if (!confirmedOnly.includes(link.raw))
          confirmedOnly = [...confirmedOnly, link.raw];
        seen = { ...seen, confirmOnly: true };
        return;
      }
      if (
        !("error" in peek) &&
        at >= 0 &&
        inviteIdentityConflict(
          { cookie: browsers[at].cookie } as never,
          peek,
          null,
          false,
        )
      )
        return false;
      if (sessions.length === MAX_SESSIONS) return false;
      const result = await acceptInvite(link.raw, { userAgent: null });
      if (!result.ok) return false;
      used(
        link,
        at,
        was,
        isConfirmed(link.of) && (!before || link.kind === "confirm"),
      );
      faults = {
        ...faults,
        linkTwice: faults.linkTwice || accepted.includes(link.raw),
        confirmTwice: faults.confirmTwice || confirmedOnly.includes(link.raw),
        wallRowAsLink: faults.wallRowAsLink || link.kind === "email",
        confirmMadeSession:
          faults.confirmMadeSession ||
          (link.kind === "confirm" && was === link.of),
      };
      if (!accepted.includes(link.raw)) accepted = [...accepted, link.raw];
      signedInWith(result.rawSessionId, link.of, where);
      if (link.kind === "confirm" && where !== "none")
        seen = { ...seen, confirmBrowser: true };
    },
  );
};
// The code of a mail, typed in a browser (handleEmailCodeSubmit). Anyone may know the code.
export const typeCode = (which: Slot, browser: Browser) =>
  step(
    links[which]?.kind === "email" &&
      (browsers[browser]?.pending ?? "") !== "" &&
      sessions.length < MAX_SESSIONS,
    async () => {
      const link = links[which];
      const was = memberOf(browser);
      const before = isConfirmed(link.of);
      const first = !signedIn.includes(link.of);
      const result = await acceptEmailCode(
        browsers[browser].pending,
        emailCodeOf(link.raw),
        { userAgent: null, sessionUserId: was === "" ? null : idOf(was) },
      );
      if (!result.ok) return false;
      const matched =
        first ||
        (set[link.of].address === link.bound && set[link.of].confirmed);
      used(link, browser, was, !before && isConfirmed(link.of));
      faults = {
        ...faults,
        linkTwice: faults.linkTwice || accepted.includes(link.raw),
        unmatched: faults.unmatched || !matched,
        otherBrowser: faults.otherBrowser || link.asker !== browser,
        afterRestart: faults.afterRestart || link.boot !== boots,
      };
      if (!accepted.includes(link.raw)) accepted = [...accepted, link.raw];
      signedInWith(result.rawSessionId, link.of, browser);
      seen = { ...seen, code: first ? "first" : "signedIn" };
    },
  );

export const linkSingleUse = (): boolean => !faults.linkTwice;
export const confirmSingleUse = (): boolean => !faults.confirmTwice;
export const replacedLinkDead = (): boolean => !faults.replaced;
export const addressBound = (): boolean => !faults.bound;
export const addressChangeKillsLinks = (): boolean => !faults.addressChange;
export const confirmCurrentAddress = (): boolean => !faults.otherAddress;
export const emailLinkMatchable = (): boolean => !faults.unmatched;
export const wallRowCodeOnly = (): boolean => !faults.wallRowAsLink;
export const confirmNeedsMailbox = (): boolean => !faults.notMailed;
export const noSessionSwap = (): boolean => !faults.swap;
export const confirmOnlyInSignedIn = (): boolean => !faults.confirmMadeSession;
export const codeInAskingBrowser = (): boolean => !faults.otherBrowser;
export const codeEndsAtRestart = (): boolean => !faults.afterRestart;
