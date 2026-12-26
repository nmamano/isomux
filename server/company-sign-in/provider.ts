// The OpenID Connect client (openid-client): discovery, the authorization
// address, the code exchange and the refresh. A token never leaves this module
// but in its return value, and no error object does: a fetch error can carry a
// URL, so every failure is a fixed reason code.

import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import * as oidc from "openid-client";
import type { CompanySignInReason } from "../../shared/contract-shapes.ts";
import type { Groups } from "./rules.ts";
import { entraTenant, providerHash, type CompanyProvider } from "./settings.ts";

export interface CompanyIdentity {
  issuer: string;
  // The provider's permanent id: `sub`, and for Entra "<tid>:<oid>".
  accountId: string;
  name: string | null;
  email: string | null;
  // email_verified, or xms_edov on Entra.
  emailVerified: boolean;
  groups: Groups;
}

export type ProviderFailure = {
  ok: false;
  reason: CompanySignInReason;
  // The provider's error text, for an owner's test result only.
  detail: string | null;
};

export type ExchangeResult =
  | { ok: true; identity: CompanyIdentity; refreshToken: string | null }
  | ProviderFailure;

export interface AuthorizationRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  // Google gives a refresh token only on its consent page.
  consent: boolean;
}

const TIMEOUT_SEC = 10;
const KEEP_DOCUMENT_MS = 60 * 60 * 1000;
const MAX_DETAIL = 300;

const failure = (
  reason: CompanySignInReason,
  detail: string | null = null,
): ProviderFailure => ({
  ok: false,
  reason,
  detail: detail?.slice(0, MAX_DETAIL) ?? null,
});

// ---- The provider's document ----

class Unreachable extends TypeError {}
// The global fetch at the time of the call. Any throw of it means that nobody
// answered: a name, a connection, a certificate or the time limit.
const callProvider: oidc.CustomFetch = async (url, options) => {
  try {
    return await globalThis.fetch(url, options as RequestInit);
  } catch {
    throw new Unreachable("no answer");
  }
};

const ENDPOINTS = [
  "authorization_endpoint",
  "token_endpoint",
  "jwks_uri",
  "userinfo_endpoint",
] as const;

const documents = new Map<
  string,
  { config: Promise<oidc.Configuration>; at: number }
>();

// One read of the document for everybody who asks at the same time.
function configOf(provider: CompanyProvider): Promise<oidc.Configuration> {
  const key = providerHash(provider);
  const known = documents.get(key);
  if (known && Math.abs(Date.now() - known.at) < KEEP_DOCUMENT_MS)
    return known.config;
  const config = readDocument(provider);
  // The live one and a draft's; more are of earlier drafts.
  if (documents.size >= 4) documents.clear();
  documents.set(key, { config, at: Date.now() });
  config.catch(() => {
    if (documents.get(key)?.config === config) documents.delete(key);
  });
  return config;
}

async function readDocument(
  provider: CompanyProvider,
): Promise<oidc.Configuration> {
  const config = await oidc.discovery(
    new URL(provider.issuer),
    provider.clientId,
    undefined,
    // In the body when the provider takes it there. The header form
    // percent-encodes "-" and "_", and Okta then refuses a correct secret.
    (as, client, body, headers) =>
      (as.token_endpoint_auth_methods_supported?.includes("client_secret_post")
        ? oidc.ClientSecretPost(provider.clientSecret)
        : oidc.ClientSecretBasic(provider.clientSecret))(
        as,
        client,
        body,
        headers,
      ),
    {
      execute: [oidc.enableNonRepudiationChecks],
      timeout: TIMEOUT_SEC,
      [oidc.customFetch]: callProvider,
    },
  );
  const document = config.serverMetadata();
  // The library excuses some issuers (Entra's /common, B2C). None is allowed.
  if (new URL(document.issuer).href !== new URL(provider.issuer).href)
    throw new Error("another issuer");
  for (const name of ENDPOINTS) {
    const address = document[name];
    if (address === undefined && name === "userinfo_endpoint") continue;
    if (!address || new URL(address).protocol !== "https:")
      throw new Error(`${name} is not https`);
  }
  return config;
}

// The document, or why the browser must not leave.
async function open(
  provider: CompanyProvider,
): Promise<{ ok: true; config: oidc.Configuration } | ProviderFailure> {
  try {
    return { ok: true, config: await configOf(provider) };
  } catch (err) {
    const answer = (err as { cause?: unknown }).cause;
    return failure(
      isSilence(err) || (answer instanceof Response && answer.status >= 500)
        ? "unreachable"
        : "bad_issuer",
    );
  }
}

// ---- Errors ----

const codeOf = (err: unknown) => (err as { code?: unknown } | null)?.code;
const isSilence = (err: unknown) =>
  err instanceof Unreachable || codeOf(err) === "OAUTH_TIMEOUT";

function whyOf(err: unknown): ProviderFailure {
  if (isSilence(err)) return failure("unreachable");
  if (err instanceof oidc.AuthorizationResponseError)
    return failure(
      err.error === "access_denied" ? "not_assigned" : "provider_error",
      err.error_description ?? err.error,
    );
  if (err instanceof oidc.ResponseBodyError)
    return failure(
      err.error === "invalid_client" ? "bad_client" : "provider_error",
      err.error_description ?? err.error,
    );
  // A 401 with a challenge header: Okta's answer to a wrong secret.
  if (err instanceof oidc.WWWAuthenticateChallengeError)
    return failure("bad_client");
  // An answer that is no answer of a token endpoint. All the rest is a check
  // of the ID token that failed.
  const bad = [
    "OAUTH_RESPONSE_IS_NOT_CONFORM",
    "OAUTH_RESPONSE_IS_NOT_JSON",
    "OAUTH_PARSE_ERROR",
  ];
  return failure(
    bad.includes(String(codeOf(err))) ? "provider_error" : "bad_token",
  );
}

// ---- The calls ----

export async function authorizationUrl(
  provider: CompanyProvider,
  request: AuthorizationRequest,
): Promise<{ ok: true; url: string } | ProviderFailure> {
  const opened = await open(provider);
  if (!opened.ok) return opened;
  const { config } = opened;
  const supported = config.serverMetadata().scopes_supported ?? [];
  // A scope that a server does not know fails the whole sign-in.
  const scopes = ["offline_access", "groups"].filter((s) =>
    supported.includes(s),
  );
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: request.redirectUri,
    scope: ["openid", "profile", "email", ...scopes].join(" "),
    state: request.state,
    nonce: request.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(request.codeVerifier),
    code_challenge_method: "S256",
    ...(provider.issuer === GOOGLE_ISSUER
      ? { access_type: "offline", hd: provider.domain ?? "" }
      : {}),
    ...(request.consent ? { prompt: "consent" } : {}),
  });
  return { ok: true, url: url.href };
}

type Tokens = oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;

// `search` is the query that the browser brought to the redirect address.
export async function exchangeCode(
  provider: CompanyProvider,
  search: string,
  request: AuthorizationRequest,
): Promise<ExchangeResult> {
  const opened = await open(provider);
  if (!opened.ok) return opened;
  const { config } = opened;
  let answer: Tokens;
  try {
    answer = await oidc.authorizationCodeGrant(
      config,
      new URL(request.redirectUri + search),
      {
        expectedState: request.state,
        expectedNonce: request.nonce,
        pkceCodeVerifier: request.codeVerifier,
        idTokenExpected: true,
      },
    );
  } catch (err) {
    return whyOf(err);
  }
  return identityOf(provider, config, answer, answer.claims()?.sub ?? null);
}

// The answer must name `accountId`, the same account.
export async function refreshIdentity(
  provider: CompanyProvider,
  refreshToken: string,
  accountId: string,
): Promise<ExchangeResult> {
  const opened = await open(provider);
  if (!opened.ok) return opened;
  const { config } = opened;
  let answer: Tokens;
  try {
    answer = await oidc.refreshTokenGrant(config, refreshToken);
  } catch (err) {
    return whyOf(err);
  }
  // With no ID token the userinfo names the person. Entra's says no object id,
  // and Entra always sends an ID token.
  const sub =
    answer.claims()?.sub ?? (entraTenant(provider.issuer) ? null : accountId);
  const result = await identityOf(provider, config, answer, sub);
  if (result.ok && result.identity.accountId !== accountId)
    return failure("bad_token");
  return result;
}

const word = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

async function identityOf(
  provider: CompanyProvider,
  config: oidc.Configuration,
  answer: Tokens,
  sub: string | null,
): Promise<ExchangeResult> {
  if (!sub) return failure("bad_token");
  const { issuer, groupsClaim } = provider;
  const tenant = entraTenant(issuer);
  let claims: Record<string, unknown> = { ...answer.claims() };
  // Okta's ID token has no email_verified. Entra's and Google's userinfo know
  // nothing that their ID token lacks.
  const lacks =
    claims.email_verified === undefined || claims[groupsClaim] === undefined;
  if (
    lacks &&
    !tenant &&
    issuer !== GOOGLE_ISSUER &&
    config.serverMetadata().userinfo_endpoint
  )
    try {
      const more = await oidc.fetchUserInfo(config, answer.access_token, sub);
      // "Verified" is about the address beside it, so both come from one
      // answer: the one that says both, else the ID token.
      const said = [claims, more].filter((c) => c.email !== undefined);
      const { email, email_verified } =
        said.find((c) => c.email_verified !== undefined) ?? said[0] ?? {};
      claims = { ...more, ...claims, email, email_verified };
    } catch (err) {
      const why = whyOf(err);
      return why.reason === "bad_client" ? failure("provider_error") : why;
    }
  let accountId = sub;
  if (tenant) {
    const oid = word(claims.oid)?.toLowerCase();
    if (!oid || word(claims.tid)?.toLowerCase() !== tenant)
      return failure("bad_token");
    accountId = `${tenant}:${oid}`;
  }
  if (
    issuer === GOOGLE_ISSUER &&
    word(claims.hd)?.toLowerCase() !== provider.domain
  )
    return failure("wrong_domain");
  return {
    ok: true,
    identity: {
      issuer,
      accountId,
      name: word(claims.name),
      email: word(claims.email),
      emailVerified: tenant
        ? [true, 1, "1", "true"].includes(claims.xms_edov as string)
        : claims.email_verified === true,
      groups: groupsOf(claims, groupsClaim),
    },
    refreshToken: answer.refresh_token ?? null,
  };
}

function groupsOf(claims: Record<string, unknown>, name: string): Groups {
  const value = claims[name];
  // Entra sends a marker in place of more than 200 groups.
  const elsewhere = claims._claim_names;
  if (
    value === undefined &&
    typeof elsewhere === "object" &&
    elsewhere !== null &&
    Object.hasOwn(elsewhere, name)
  )
    return "too-many";
  const list: unknown[] = Array.isArray(value) ? value : [value];
  return list.filter((group) => typeof group === "string");
}

export function _testResetProviderCache(): void {
  documents.clear();
}
