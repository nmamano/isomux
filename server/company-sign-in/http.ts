// The browser side of company sign-in: GET /auth/company (the wall's link) and
// GET /auth/company/callback (where the provider sends the browser back). One
// callback serves three purposes, sealed in the pending cookie: sign in,
// Connect and Test (rules.ts).

import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import { isIsomuxApp } from "../../shared/in-app-view.ts";
import { randomBytes } from "crypto";
import {
  acceptCompanyAccount,
  readSessionCookie,
  validateSession,
  type AcceptOk,
  type CompanyEnds,
} from "../auth.ts";
import { clientLimitApplies } from "../mail/email-sign-in-limits.ts";
import { officeLockedNow } from "../office-lock-gate.ts";
import { getUserById } from "../users.ts";
import {
  accountKeyOf,
  companyAccountsUnreadable,
  holdsCompanyToken,
  saveCompanyAccount,
  whoHolds,
  type KeptToken,
} from "./accounts.ts";
import { addCompanyMember } from "./add-member.ts";
import { COMPANY_SIGN_IN_ACTOR } from "./card-keys.ts";
import { noteStandings, refuseMember } from "./check.ts";
import { applyGroupRole } from "./group-roles.ts";
import { noteGroups } from "./known-groups.ts";
import { newcomer, tellNewMember } from "./new-member.ts";
import { dropOffer, putOffer, putTestResult } from "./offers.ts";
import {
  PENDING_TTL_MS,
  pendingClearCookie,
  pendingSetCookie,
  readPending,
  safeReturnPath,
  sealPending,
  type PendingSignIn,
} from "./pending-cookie.ts";
import {
  authorizationUrl,
  exchangeCode,
  refreshIdentity,
  type CompanyIdentity,
  type ExchangeResult,
  type ProviderFailure,
} from "./provider.ts";
import {
  admitCallback,
  entryOf,
  settleCallback,
  type CallbackPurpose,
  type Groups,
} from "./rules.ts";
import { withSeat } from "./seats.ts";
import {
  clientKeyOf,
  companyRedirectUri,
  groupsKeyOf,
  liveProvider,
  loadCompanySignIn,
  markTested,
  nextProvider,
  providerHash,
  rulesFor,
  type CompanyProvider,
} from "./settings.ts";
import { forgetWaiting, noteWaiting } from "./waiting.ts";

// At most this many code exchanges at once, and callbacks per client in a
// minute.
const MAX_EXCHANGES_AT_ONCE = 20;
const MAX_CALLBACKS_PER_CLIENT_MINUTE = 300;
const MINUTE_MS = 60_000;

// A sign-in of our phone app. Its web view holds the pending cookie, and the
// person is at the provider in the phone's own sign-in sheet. So the provider
// brings the answer to the sheet, and the office sends it on to the app, which
// opens the callback again in the web view (internal-docs/mobile-apps.md).
const APP_STATE = "app.";
const APP_ANSWER_PAGE = "https://isomux.com/app/signed-in";

const fromApp = (req: Request) => isIsomuxApp(req.headers.get("user-agent"));

// Where Connect and Test end: the office opens the settings pane there.
export const COMPANY_ACCOUNT_PAGE = "/?settings=company-account";
export const COMPANY_SETTINGS_PAGE = "/?settings=company-sign-in";

// What the public page says, with its status. Never the provider's own words.
export const COMPANY_PAGES = {
  // The callback of no pending sign-in: another browser, too late, a restart.
  again: 400,
  // The settings changed, or company sign-in is off.
  changed: 409,
  busy: 429,
  unreachable: 424,
  // The provider does not let this person in.
  notAllowed: 403,
  // Nobody in the office has this account.
  unknownPerson: 403,
  // The same, and the owners hear of them.
  waiting: 403,
  // A new person, and no seat of the Enterprise Contract is free, or the seat
  // service refuses the office.
  noSeat: 409,
  seatRefused: 409,
  // The set-up is wrong: only an owner can help.
  setUp: 424,
  // The office cannot read its records, or could not write them.
  records: 409,
  notSaved: 500,
} as const;
export type CompanyPage = keyof typeof COMPANY_PAGES;

// The pages and the end of a good sign-in are auth-middleware's.
export interface CompanyPages {
  page(kind: CompanyPage): Response;
  // The browser is signed in as `current`, and `other` came back.
  conflict(current: string, other: string): Response;
  signedIn(result: AcceptOk, landing: string): Promise<Response>;
}

// ---- The way out ----

// The provider that the purpose uses now: a test takes the draft.
export function providerFor(
  kind: CallbackPurpose["kind"],
): CompanyProvider | null {
  if (kind !== "test") return liveProvider();
  const now = loadCompanySignIn();
  if (now === "unreadable") return null;
  const provider = nextProvider(now);
  return provider?.clientSecret ? provider : null;
}
const hashOf = (provider: CompanyProvider | null) =>
  provider && providerHash(provider);

// The address the browser opens at the provider, and the pending cookie that
// goes with it.
export async function startCompanySignIn(input: {
  purpose: CallbackPurpose;
  returnPath: string;
  // The request comes from our phone app.
  app: boolean;
  consent?: boolean;
}): Promise<
  | { ok: true; url: string; setCookie: string }
  | ProviderFailure
  | { ok: false; reason: "not_set_up" }
> {
  const { purpose, returnPath } = input;
  const provider = providerFor(purpose.kind);
  const redirectUri = companyRedirectUri();
  if (!provider || !redirectUri) return { ok: false, reason: "not_set_up" };
  const random = () => randomBytes(32).toString("base64url");
  const pending: PendingSignIn = {
    state: (input.app ? APP_STATE : "") + random(),
    nonce: random(),
    codeVerifier: random(),
    providerHash: providerHash(provider),
    purpose,
    returnPath,
    expiresAt: Date.now() + PENDING_TTL_MS,
    // A second test would get no refresh token without the consent page.
    consent:
      provider.issuer === GOOGLE_ISSUER &&
      (input.consent === true || purpose.kind === "test"),
  };
  const made = await authorizationUrl(provider, { ...pending, redirectUri });
  if (!made.ok) return made;
  return { ...made, setCookie: pendingSetCookie(sealPending(pending)) };
}

function seeOther(location: string, cookie: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      "Set-Cookie": cookie,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function failurePage(pages: CompanyPages, { reason }: ProviderFailure) {
  if (reason === "unreachable") return pages.page("unreachable");
  return pages.page(
    reason === "not_assigned" || reason === "wrong_domain"
      ? "notAllowed"
      : "setUp",
  );
}

export async function handleCompanyStart(
  req: Request,
  url: URL,
  pages: CompanyPages,
): Promise<Response> {
  if (companyAccountsUnreadable()) return pages.page("records");
  const started = await startCompanySignIn({
    purpose: { kind: "sign-in" },
    returnPath: safeReturnPath(url.searchParams.get("next")),
    app: fromApp(req),
  });
  if (started.ok) return seeOther(started.url, started.setCookie);
  if (started.reason === "not_set_up") return pages.page("changed");
  return failurePage(pages, started);
}

// ---- The way back ----

const callbacks = new Map<string, number[]>();
let exchanges = 0;

function admitClient(where: { onBox: boolean; client: string }): boolean {
  if (!clientLimitApplies(where)) return true;
  const from = Date.now() - MINUTE_MS;
  for (const [client, times] of callbacks)
    if (times[times.length - 1] <= from) callbacks.delete(client);
  const recent = (callbacks.get(where.client) ?? []).filter((t) => t > from);
  if (recent.length >= MAX_CALLBACKS_PER_CLIENT_MINUTE) return false;
  callbacks.set(where.client, [...recent, Date.now()]);
  return true;
}

type Started = { url: string; setCookie: string };

export async function handleCompanyCallback(
  req: Request,
  url: URL,
  where: { onBox: boolean; client: string },
  pages: CompanyPages,
): Promise<Response> {
  if (!admitClient(where)) return pages.page("busy");
  if (url.searchParams.get("state")?.startsWith(APP_STATE) && !fromApp(req)) {
    const page = answerForApp(url);
    // Leaves the cookie alone: anyone can write a link that comes here.
    if (page) return page;
  }
  const end = await callback(req, url, pages);
  if (!(end instanceof Response)) return seeOther(end.url, end.setCookie);
  // Each pending sign-in ends here, also a refused one.
  end.headers.append("Set-Cookie", pendingClearCookie());
  return end;
}

// Asks and changes nothing. The office names itself, by its Public URL: the app
// takes the answer only for the office where the person began, else a hostile
// office could collect a code of this one.
function answerForApp(url: URL): Response | null {
  const redirectUri = companyRedirectUri();
  if (!redirectUri) return null;
  const answer = new URLSearchParams({
    office: new URL(redirectUri).origin,
    answer: url.search.slice(1),
  });
  return new Response(null, {
    status: 303,
    headers: {
      // Behind the "#", so that our site does not get it.
      Location: `${APP_ANSWER_PAGE}#${answer}`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

// The live session of the browser. Read again after each wait.
const sessionOf = (req: Request) => validateSession(readSessionCookie(req));

async function callback(
  req: Request,
  url: URL,
  pages: CompanyPages,
): Promise<Response | Started> {
  const pending = readPending(req);
  const kind = pending?.purpose.kind ?? "sign-in";
  const provider = providerFor(kind);
  const redirectUri = companyRedirectUri();
  const admitted = admitCallback({
    pending,
    state: url.searchParams.get("state"),
    session: sessionOf(req)?.sessionIdHash ?? null,
    providerHash: hashOf(provider),
    now: Date.now(),
  });
  if (!admitted.ok || !pending || !provider || !redirectUri)
    return pages.page(
      !admitted.ok && admitted.reason === "provider_changed"
        ? "changed"
        : "again",
    );
  if (companyAccountsUnreadable()) return pages.page("records");
  if (exchanges >= MAX_EXCHANGES_AT_ONCE) return pages.page("busy");
  exchanges++;
  let end: Response | Started | "needs-seat";
  let back: Back;
  try {
    const answer = await exchangeCode(provider, url.search, {
      ...pending,
      redirectUri,
    });
    if (pending.purpose.kind === "test")
      return await endTest(req, provider, pending.purpose.session, answer);
    if (!answer.ok) return failurePage(pages, answer);
    back = { req, provider, pending, pages, ...answer };
    end = await (pending.purpose.kind === "connect"
      ? endConnect(back)
      : endSignIn(back));
  } finally {
    exchanges--;
  }
  // The seats are given one at a time, and slowly when the service is slow: who
  // waits for one keeps no place of an exchange.
  return end === "needs-seat" ? endWithSeat(back) : end;
}

interface Back {
  req: Request;
  provider: CompanyProvider;
  pending: PendingSignIn;
  pages: CompanyPages;
  identity: CompanyIdentity;
  refreshToken: string | null;
  endsAt: number | null;
}

// rules.ts, with everything read now: the exchange waited for the provider.
function settle(
  req: Request,
  purpose: CallbackPurpose,
  used: CompanyProvider,
  identity: CompanyIdentity,
) {
  const rules = rulesFor(used);
  if (rules === "unreadable" || companyAccountsUnreadable()) return null;
  const session = sessionOf(req);
  const who = whoHolds(identity);
  return {
    session,
    rules,
    who,
    result: settleCallback({
      purpose,
      usedProviderHash: providerHash(used),
      providerHash: hashOf(providerFor(purpose.kind)),
      entry: entryOf(identity.groups, rules),
      who,
      sessionMember: session?.userId ?? null,
    }),
  };
}

// The refresh token to save, or null to keep the one that the office holds for
// this account already: Google gives one only at its consent page. "none": the
// office has none either. `member` null: a new person.
function tokenFor(
  back: Back,
  member: string | null,
): KeptToken | null | "none" {
  const { identity, provider, refreshToken, endsAt } = back;
  const account = accountKeyOf(identity);
  const clientKey = clientKeyOf(provider);
  if (refreshToken) return { token: refreshToken, account, clientKey, endsAt };
  return member && holdsCompanyToken(member, account, clientKey)
    ? null
    : "none";
}
// No refresh token: once more through Google's consent page, else the end.
async function withoutToken(back: Back): Promise<Response | Started> {
  const { provider, pending, pages } = back;
  if (provider.issuer !== GOOGLE_ISSUER || pending.consent)
    return pages.page("setUp");
  const { purpose, returnPath } = pending;
  const again = await startCompanySignIn({
    purpose,
    returnPath,
    app: fromApp(back.req),
    consent: true,
  });
  return again.ok ? again : pages.page("changed");
}

// Shows whose account it is; the click connects it (company-sign-in.ts in
// routes/handlers).
async function endConnect(back: Back): Promise<Response | Started> {
  const { req, provider, pending, pages, identity } = back;
  const settled = settle(req, pending.purpose, provider, identity);
  if (!settled) return pages.page("records");
  const { result, session } = settled;
  if (result.do !== "show" || !session)
    return pages.page(result.do === "provider_changed" ? "changed" : "again");
  const token = tokenFor(back, result.member);
  if (token === "none") return withoutToken(back);
  putOffer(session.sessionIdHash, {
    from: "connect",
    identity,
    token,
    providerHash: providerHash(provider),
    at: Date.now(),
  });
  return seeOffice(COMPANY_ACCOUNT_PAGE);
}
const seeOffice = (path: string) =>
  new Response(null, {
    status: 303,
    headers: { Location: path, "Cache-Control": "no-store" },
  });

const sameGroups = (a: Groups, b: Groups) =>
  a === "too-many" || b === "too-many"
    ? a === b
    : new Set(a).symmetricDifference(new Set(b)).size === 0;

// The test: the sign-in, then one refresh that must name the same account with
// the same groups: the checks see only what a refresh names. Its result, good
// or bad, is on the settings page.
async function endTest(
  req: Request,
  provider: CompanyProvider,
  session: string,
  answer: ExchangeResult,
): Promise<Response> {
  const hash = providerHash(provider);
  const fail = ({ reason, detail }: Omit<ProviderFailure, "ok">) => {
    dropOffer(session);
    putTestResult(session, {
      ok: false,
      at: Date.now(),
      providerHash: hash,
      reason,
      detail,
    });
    return seeOffice(COMPANY_SETTINGS_PAGE);
  };
  if (!answer.ok) return fail(answer);
  const { identity, refreshToken, endsAt } = answer;
  if (!refreshToken) return fail({ reason: "no_refresh_token", detail: null });
  const refreshed = await refreshIdentity(
    provider,
    refreshToken,
    identity.accountId,
  );
  if (!refreshed.ok)
    return fail({ reason: "refresh_failed", detail: refreshed.detail });
  const { groups } = refreshed.identity;
  if (!sameGroups(identity.groups, groups))
    return fail({ reason: "groups_differ", detail: null });
  const settled = settle(req, { kind: "test", session }, provider, identity);
  const entry = settled && entryOf(groups, settled.rules);
  if (entry && !entry.ok && entry.reason === "too_many_groups")
    return fail({ reason: "too_many_groups", detail: null });
  noteGroups(accountKeyOf(identity), groupsKeyOf(provider), groups);
  const at = Date.now();
  putTestResult(session, { ok: true, at, providerHash: hash, identity });
  if (settled?.result.do === "show")
    putOffer(session, {
      from: "test",
      identity,
      token: {
        token: refreshed.refreshToken ?? refreshToken,
        account: accountKeyOf(identity),
        clientKey: clientKeyOf(provider),
        endsAt,
      },
      providerHash: hash,
      at,
    });
  markTested(hash, groups === "too-many");
  return seeOffice(COMPANY_SETTINGS_PAGE);
}

async function endSignIn(
  back: Back,
): Promise<Response | Started | "needs-seat"> {
  const { end } = await signInStep(back, false);
  return end;
}
// A new person whom the first step let in. Everything is asked again in the step
// that makes them: the seat service can take a while.
async function endWithSeat(back: Back): Promise<Response | Started> {
  const seat = await withSeat(() => signInStep(back, true));
  // The owners' card about the seats.
  noteStandings();
  if (!seat.ok)
    return back.pages.page(
      seat.reason === "seats_full" ? "noSeat" : "seatRefused",
    );
  const { end } = seat.value;
  if (end === "needs-seat") throw new Error("asked for a seat with one");
  return end;
}

// Decides and saves inside the step that makes the session: nothing comes
// between them. `made`: the person is a member now, also when only their session
// or their role could not be saved.
async function signInStep(
  back: Back,
  hasSeat: boolean,
): Promise<{ made: boolean; end: Response | Started | "needs-seat" }> {
  const { req, provider, pending, pages, identity } = back;
  type Refused = CompanyPage | "consent" | "needs-seat" | { conflict: string };
  let made = false;
  let followRole = () => {};
  const decide = ({
    endRefused,
    endBeforeReturn,
  }: CompanyEnds): { userId: string } | { refused: Refused } => {
    const settled = settle(req, pending.purpose, provider, identity);
    if (!settled) return { refused: "records" };
    // A move began while they waited: what is written now does not go along.
    if (hasSeat && officeLockedNow()) return { refused: "changed" };
    const { result, session, rules, who } = settled;
    const entry = entryOf(identity.groups, rules);
    const inOwnersGroup = entry.ok && entry.inOwnersGroup;
    if (result.do === "conflict" && session)
      return { refused: { conflict: session.username } };
    if (result.do === "provider_changed") return { refused: "changed" };
    if (!entry.ok) forgetWaiting(identity);
    // The refresh token stays: the provider did not refuse it.
    if (result.do === "refuse") {
      const why = { by: "groups", detail: null } as const;
      refuseMember(result.member, false, why, endRefused);
    }
    let member: string;
    if (result.do === "newcomer") {
      const next = newcomer({ identity, who, rules });
      if (next.do === "ask-owners")
        return { refused: noteWaiting(identity) ? "waiting" : "unknownPerson" };
      const token = tokenFor(back, null);
      if (token === "none") return { refused: "consent" };
      if (!hasSeat) return { refused: "needs-seat" };
      member = addCompanyMember({
        name: next.name,
        inOwnersGroup,
        identity,
        actor: COMPANY_SIGN_IN_ACTOR,
        saveAccount: (userId) =>
          saveCompanyAccount(userId, identity, token, Date.now()),
      });
      made = true;
    } else if (result.do === "sign-in") {
      member = result.member;
      const token = tokenFor(back, member);
      if (token === "none") return { refused: "consent" };
      endBeforeReturn(member);
      saveCompanyAccount(member, identity, token, Date.now());
    } else return { refused: "notAllowed" };
    noteGroups(accountKeyOf(identity), groupsKeyOf(provider), identity.groups);
    followRole = applyGroupRole(member, inOwnersGroup);
    return { userId: member };
  };
  let accepted;
  try {
    accepted = await acceptCompanyAccount(
      req.headers.get("user-agent"),
      decide,
    );
  } catch {
    // No error text: it can name a file with the member's id.
    console.error("[company-sign-in] a sign-in could not be saved");
    return { made, end: pages.page("notSaved") };
  } finally {
    // Also when only the session could not be saved: they are a member, or the
    // role changed.
    if (made) tellNewMember();
    followRole();
  }
  if (accepted.ok)
    return { made, end: await pages.signedIn(accepted, pending.returnPath) };
  const { refused } = accepted;
  if (refused === "needs-seat") return { made, end: refused };
  if (refused === "consent") return { made, end: await withoutToken(back) };
  if (typeof refused === "string") return { made, end: pages.page(refused) };
  const who = whoHoldsName(identity);
  return { made, end: pages.conflict(refused.conflict, who) };
}

// Whom the conflict page names: the member of the account, else the person.
function whoHoldsName(identity: CompanyIdentity): string {
  const who = whoHolds(identity);
  const member = who.kind === "member" ? getUserById(who.id)?.name : null;
  return member ?? identity.name ?? identity.email ?? identity.accountId;
}

export function _testResetCompanyHttp(): void {
  callbacks.clear();
  exchanges = 0;
}
