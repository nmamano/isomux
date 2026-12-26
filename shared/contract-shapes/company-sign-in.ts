// Company sign-in (task ab6183d8, internal-docs/company-sign-in-design.md):
// members sign in with their company account over OpenID Connect.

// Why the provider or its answer was refused. The provider's own text goes to
// owners only: a test result, the settings page, the list of paused members
// and the audit log.
export type CompanySignInReason =
  // The issuer, or an address its document names, does not answer.
  | "unreachable"
  // The issuer's document names another issuer, or an address with no TLS.
  | "bad_issuer"
  // The client ID or the client secret is wrong or expired.
  | "bad_client"
  // The provider refused the person (access_denied).
  | "not_assigned"
  | "no_refresh_token"
  | "refresh_failed"
  // Entra sent its marker in place of the groups.
  | "too_many_groups"
  // Google: the account is not in the company's domain.
  | "wrong_domain"
  // The ID token failed a check (signature, issuer, audience, nonce, times).
  | "bad_token"
  // Any other error of the provider.
  | "provider_error";

// Why the office cannot check a member.
export type CompanyCheckFailure =
  | CompanySignInReason
  // The answer names another account.
  | "other_account"
  // The switch is on, and the client secret or the Public URL is gone.
  | "no_provider"
  // The refresh token is of an earlier client: only a new sign-in helps.
  | "earlier_client";

export interface CompanyProviderWire {
  issuer: string;
  clientId: string;
  secretSet: boolean;
  // The company's Google Workspace domain; null for other issuers.
  domain: string | null;
  // The claim that holds the groups.
  groupsClaim: string;
}

export type CompanySignInBlockerWire =
  | "public_url_needed"
  | "provider_needed"
  // No passed test of exactly the draft's values.
  | "test_needed";

// The last test the calling browser session ran, only while the office has
// exactly the values it tested.
export type CompanySignInTestWire =
  | {
      ok: true;
      at: number;
      name: string | null;
      email: string | null;
      emailVerified: boolean;
      groups: string[];
      // The tested account is connected to the caller.
      connected: boolean;
      // "Connect this account to me": the id for companyAccount.confirm, or
      // null once it is used or 10 minutes old.
      offer: string | null;
    }
  | {
      ok: false;
      at: number;
      reason: CompanySignInReason;
      // The provider's error text, plain, at most 300 characters.
      detail: string | null;
    };

// Which file the office cannot read (or misses): who has which account and who
// is paused, or the provider's values. The detail `damaged` of the 503
// "records_unreadable" that GET /api/company-sign-in answers then.
export interface CompanyDamageWire {
  records: boolean;
  settings: boolean;
}

// POST /api/company-sign-in/start-empty: exactly what the page said is lost,
// at least one. The answer is the 409 "changed" when it is not that any more.
export interface CompanyStartEmptyReq {
  records?: true;
  settings?: true;
}

// What a member who is signed in must do about company sign-in. `at`: when they
// are paused, unless they do it.
export type CompanyNoticeWire =
  // The provider ends their sign-in within 30 days, or it is of an earlier
  // client of the same provider.
  | { kind: "sign-in-again"; at: number }
  // Their account is of an earlier provider.
  | { kind: "connect-again"; at: number }
  // An owner who connected the account of a test: its client is not live yet.
  | { kind: "take-new-values"; at: number }
  // To an owner whose session came from the admin socket: nobody else gets in.
  | { kind: "records-damaged" };

// GET /api/company-sign-in
export interface CompanySignInWire {
  enabled: boolean;
  // On, with a provider and a configured Public URL: the wall shows the link.
  live: boolean;
  // The address IT registers at the provider; null with no Public URL.
  redirectUri: string | null;
  // What sign-ins use now, and the saved values that are not live yet.
  provider: CompanyProviderWire | null;
  draft: CompanyProviderWire | null;
  // What stops the draft (or the live provider) from going live now.
  blockers: CompanySignInBlockerWire[];
  test: CompanySignInTestWire | null;
  onHold: CompanyOnHoldWire;
  failing: CompanyFailingWire | null;
}

// The members who are on hold while the switch is on; while it is off, who
// would be if it went on now.
export interface CompanyOnHoldWire {
  members: number;
  // Of these, the ones whom no check can help: the office has no refresh token
  // of theirs for this client, so they sign in again.
  signInAgain: number;
  // Whether the caller is one of them, and what ends it.
  you: "check" | "sign-in" | null;
}

// The members whom the office cannot check now, and who are not refused.
export interface CompanyFailingWire {
  // The gravest one, with its text of the provider.
  reason: CompanyCheckFailure;
  detail: string | null;
  members: number;
  since: number;
  // When the next of them is paused; null when all of them are.
  pausesAt: number | null;
}

export type CompanyPauseCause =
  // The provider refused the member, or their groups do not let them in.
  | "provider"
  | "groups"
  // On hold: no good answer for 24 hours, or no refresh token of theirs.
  | "not_checked"
  | "sign_in_again";

// GET /api/company-sign-in/paused: the members who are paused now, the refused
// ones first.
export interface CompanyPausedRes {
  members: CompanyPausedMemberWire[];
}
export interface CompanyPausedMemberWire {
  username: string;
  owner: boolean;
  // Refused: Remove member is offered. False: on hold.
  refused: boolean;
  since: number | null;
  cause: CompanyPauseCause;
  detail: string | null;
  // What is on and waits for the end of the pause.
  waits: { schedules: number; webhooks: number; scheduledMessages: number };
}

// PUT /api/company-sign-in: saves the draft. A request without a secret keeps
// the stored one, only while the issuer and the client ID stay the same.
export interface CompanySignInReq {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  domain?: string | null;
  groupsClaim?: string;
}
// The same route: drops the draft, and the live values stay.
export interface CompanySignInDropDraftReq {
  draft: null;
}

// PUT /api/company-sign-in/enabled: true makes the tested draft live.
export interface CompanySignInEnabledReq {
  enabled: boolean;
}

// POST /api/company-sign-in/test and
// POST /api/users/:username/company-account/connect: the browser opens `url`.
export interface CompanySignInStartRes {
  url: string;
}

// GET /api/users/:username/company-account
export interface CompanyAccountRes {
  // Company sign-in is on: a member can connect an account.
  available: boolean;
  connected: boolean;
  email: string | null;
  connectedAt: number | null;
  // The account is of an earlier provider: the member connects the new one.
  earlier: boolean;
  // The account that waits for the click, only in the session that brought it
  // and for 10 minutes.
  offered: { id: string; name: string | null; email: string | null } | null;
}

// POST /api/users/:username/company-account/confirm: `offered.id`, so the
// click connects the account that the page showed.
export interface CompanyAccountConfirmReq {
  offer: string;
}
