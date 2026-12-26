// The browser side of company sign-in: GET /auth/company (the wall's link) and
// GET /auth/company/callback (where the provider sends the browser back). One
// callback serves three purposes, sealed in the pending cookie: sign in,
// Connect and Test (rules.ts).

import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import { randomBytes } from "crypto";
import {
  acceptCompanyAccount,
  readSessionCookie,
  validateSession,
  type AcceptOk,
  type CompanyEnds,
} from "../auth.ts";
import { clientLimitApplies } from "../mail/email-sign-in-limits.ts";
import { getUserById } from "../users.ts";
import {
  accountKeyOf,
  companyAccountsUnreadable,
  holdsCompanyToken,
  saveCompanyAccount,
  whoHolds,
  type KeptToken,
} from "./accounts.ts";
import { refuseMember } from "./check.ts";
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
} from "./rules.ts";
import {
  clientKeyOf,
  companyRedirectUri,
  companyRules,
  liveProvider,
  loadCompanySignIn,
  markTested,
  providerHash,
  type CompanyProvider,
} from "./settings.ts";

// At most this many code exchanges at once, and callbacks per client in a
// minute.
const MAX_EXCHANGES_AT_ONCE = 20;
const MAX_CALLBACKS_PER_CLIENT_MINUTE = 300;
const MINUTE_MS = 60_000;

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
  const provider = now.draft ?? now.live;
  return provider?.clientSecret ? provider : null;
}
const hashOf = (provider: CompanyProvider | null) =>
  provider && providerHash(provider);

// The address the browser opens at the provider, and the pending cookie that
// goes with it.
export async function startCompanySignIn(input: {
  purpose: CallbackPurpose;
  returnPath: string;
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
    state: random(),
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
  url: URL,
  pages: CompanyPages,
): Promise<Response> {
  if (companyAccountsUnreadable()) return pages.page("records");
  const started = await startCompanySignIn({
    purpose: { kind: "sign-in" },
    returnPath: safeReturnPath(url.searchParams.get("next")),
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
  const end = await callback(req, url, pages);
  if (!(end instanceof Response)) return seeOther(end.url, end.setCookie);
  // Each pending sign-in ends here, also a refused one.
  end.headers.append("Set-Cookie", pendingClearCookie());
  return end;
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
  try {
    const answer = await exchangeCode(provider, url.search, {
      ...pending,
      redirectUri,
    });
    if (pending.purpose.kind === "test")
      return await endTest(req, provider, pending.purpose.session, answer);
    if (!answer.ok) return failurePage(pages, answer);
    const back = { req, provider, pending, pages, ...answer };
    return await (pending.purpose.kind === "connect"
      ? endConnect(back)
      : endSignIn(back));
  } finally {
    exchanges--;
  }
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
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return null;
  const session = sessionOf(req);
  return {
    session,
    rules,
    result: settleCallback({
      purpose,
      usedProviderHash: providerHash(used),
      providerHash: hashOf(providerFor(purpose.kind)),
      entry: entryOf(identity.groups, rules),
      who: whoHolds(identity),
      sessionMember: session?.userId ?? null,
    }),
  };
}

// The refresh token to save, or null to keep the one that the office holds for
// this account already: Google gives one only at its consent page. "none": the
// office has none either.
function tokenFor(back: Back, member: string): KeptToken | null | "none" {
  const { identity, provider, refreshToken, endsAt } = back;
  const account = accountKeyOf(identity);
  const clientKey = clientKeyOf(provider);
  if (refreshToken) return { token: refreshToken, account, clientKey, endsAt };
  return holdsCompanyToken(member, account, clientKey) ? null : "none";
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

// The test: the sign-in, then one refresh that must name the same account. Its
// result, good or bad, is on the settings page.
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
  const settled = settle(req, { kind: "test", session }, provider, identity);
  if (settled) {
    const entry = entryOf(refreshed.identity.groups, settled.rules);
    if (!entry.ok && entry.reason === "too_many_groups")
      return fail({ reason: "too_many_groups", detail: null });
  }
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
  markTested(hash);
  return seeOffice(COMPANY_SETTINGS_PAGE);
}

async function endSignIn(back: Back): Promise<Response | Started> {
  const { req, provider, pending, pages, identity } = back;
  type Refused = CompanyPage | "consent" | { conflict: string };
  // Decides and saves inside the step that makes the session: nothing comes
  // between them.
  const decide = ({
    endRefused,
    endBeforeReturn,
  }: CompanyEnds): { userId: string } | { refused: Refused } => {
    const settled = settle(req, pending.purpose, provider, identity);
    if (!settled) return { refused: "records" };
    const { result, session } = settled;
    if (result.do === "conflict" && session)
      return { refused: { conflict: session.username } };
    if (result.do === "newcomer") return { refused: "unknownPerson" };
    if (result.do === "provider_changed") return { refused: "changed" };
    // The refresh token stays: the provider did not refuse it.
    if (result.do === "refuse") {
      const why = { by: "groups", detail: null } as const;
      refuseMember(result.member, false, why, endRefused);
    }
    if (result.do !== "sign-in") return { refused: "notAllowed" };
    const token = tokenFor(back, result.member);
    if (token === "none") return { refused: "consent" };
    endBeforeReturn(result.member);
    saveCompanyAccount(result.member, identity, token, Date.now());
    return { userId: result.member };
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
    return pages.page("notSaved");
  }
  if (accepted.ok) return pages.signedIn(accepted, pending.returnPath);
  const { refused } = accepted;
  if (refused === "consent") return withoutToken(back);
  if (typeof refused === "string") return pages.page(refused);
  const who = whoHoldsName(identity);
  return pages.conflict(refused.conflict, who);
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
