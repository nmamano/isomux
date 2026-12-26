// Company sign-in (task ab6183d8, internal-docs/company-sign-in-design.md):
// members sign in with their company account over OpenID Connect.

// Why the provider or its answer was refused. Codes only: the provider's own
// text goes to an owner's test result and nowhere else.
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
  // The account that waits for the click, only in the session that brought it
  // and for 10 minutes.
  offered: { id: string; name: string | null; email: string | null } | null;
}

// POST /api/users/:username/company-account/confirm: `offered.id`, so the
// click connects the account that the page showed.
export interface CompanyAccountConfirmReq {
  offer: string;
}
