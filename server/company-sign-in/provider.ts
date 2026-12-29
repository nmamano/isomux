// The OpenID Connect client (openid-client): discovery, the authorization
// address, the code exchange and the refresh. A token never leaves this module
// but in its return value, and no error object does: a fetch error can carry a
// URL, so every failure is a fixed reason code.

import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import * as oidc from "openid-client";
import type {
  CompanyCheckFailure,
  CompanySignInReason,
} from "../../shared/contract-shapes.ts";
import { isJson, type Json } from "./files.ts";
import type { Groups } from "./rules.ts";
import {
  entraTenant,
  groupsKeyOf,
  providerHash,
  type CompanyProvider,
} from "./settings.ts";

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
  // The provider's error text, for owners only.
  detail: string | null;
};

export type ExchangeResult =
  | {
      ok: true;
      identity: CompanyIdentity;
      refreshToken: string | null;
      // When the provider ends this sign-in, whatever the checks do; null when
      // nobody knows. Of exchangeCode only: a refresh does not change it.
      endsAt: number | null;
    }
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
// Okta's own server ends each sign-in "strictly 90 days" after it, whatever the
// refreshes do. An hour less, so that the office is first: a refusal of the
// provider would pause the member as somebody who was removed.
const OKTA_SIGN_IN_MS = (90 * 24 - 1) * 60 * 60 * 1000;
const KEEP_DOCUMENT_MS = 60 * 60 * 1000;
const MAX_DETAIL = 300;

const failure = (
  reason: CompanySignInReason,
  detail: string | null = null,
): ProviderFailure => ({
  ok: false,
  reason,
  // Entra ends each text with the ids of that one call.
  detail: detail?.replace(/\s+Trace ID: .*/s, "").slice(0, MAX_DETAIL) ?? null,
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

// In the body when the provider takes it there. The header form
// percent-encodes "-" and "_", and Okta then refuses a correct secret.
const secretOf =
  ({ clientSecret }: CompanyProvider): oidc.ClientAuth =>
  (as, client, body, headers) =>
    (as.token_endpoint_auth_methods_supported?.includes("client_secret_post")
      ? oidc.ClientSecretPost(clientSecret)
      : oidc.ClientSecretBasic(clientSecret))(as, client, body, headers);

async function readDocument(
  provider: CompanyProvider,
): Promise<oidc.Configuration> {
  const config = await oidc.discovery(
    new URL(provider.issuer),
    provider.clientId,
    undefined,
    secretOf(provider),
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
  if (err instanceof oidc.ResponseBodyError) {
    // Keycloak answers a wrong secret with 401 unauthorized_client. With 400 the
    // same code speaks of the grant, not of the secret.
    const badClient =
      err.error === "invalid_client" ||
      (err.error === "unauthorized_client" && err.status === 401);
    return failure(
      badClient ? "bad_client" : "provider_error",
      err.error_description ?? err.error,
    );
  }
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
  const endsAt = endOfSignIn(provider, config);
  const sub = answer.claims()?.sub ?? null;
  const result = await identityOf(provider, config, answer, sub);
  return result.ok ? { ...result, endsAt } : result;
}

// Okta's own server has this token address. An authorization server that a
// company made there has its id in the path, and IT sets its times.
function endOfSignIn(
  { issuer }: CompanyProvider,
  config: oidc.Configuration,
): number | null {
  return config.serverMetadata().token_endpoint === `${issuer}/oauth2/v1/token`
    ? Date.now() + OKTA_SIGN_IN_MS
    : null;
}

export type CheckResultOfProvider =
  // `groupsKey`: rules.ts CheckAnswer.
  | { kind: "groups"; groups: Groups; groupsKey: string | null }
  // The provider refused the token itself.
  | { kind: "refused"; detail: string | null }
  | {
      kind: "unknown";
      reason: CompanyCheckFailure;
      detail: string | null;
    };

// access_denied is Okta's answer for a person who has the app no more.
const REFUSALS = ["invalid_grant", "interaction_required", "access_denied"];
// Entra's number for an app that IT switched off for everyone. It comes as
// unauthorized_client, which at other providers is a wrong setup.
const ENTRA_APP_OFF = 7000112;
const refuses = ({ error, cause }: oidc.ResponseBodyError): boolean =>
  REFUSALS.includes(error) ||
  (Array.isArray(cause.error_codes) &&
    cause.error_codes.includes(ENTRA_APP_OFF));

export interface CheckOptions {
  // Whether a rule reads the groups. Only then the userinfo is asked for the
  // groups that the ID token lacks.
  needsGroups: boolean;
  // Asked before each call that a stop of the office must not begin.
  goesOn(): boolean;
  // Runs as soon as the token answer is there and names no other account,
  // before any other call, and also when the office then refuses the answer:
  // the token that was sent works no more.
  gotToken(token: string): void;
}

// One check: whether the provider still lets this account in.
export async function checkRefresh(
  provider: CompanyProvider,
  refreshToken: string,
  accountId: string,
  options: CheckOptions,
): Promise<CheckResultOfProvider> {
  const unknown = ({ reason, detail }: ProviderFailure) =>
    ({ kind: "unknown", reason, detail }) as const;
  const opened = await open(provider);
  if (!opened.ok) return unknown(opened);
  if (!options.goesOn()) return unknown(failure("unreachable"));
  const { config, tokenAnswer } = refreshConfig(provider, opened.config);
  let answer: Tokens | null = null;
  let failed = failure("provider_error");
  try {
    answer = await oidc.refreshTokenGrant(config, refreshToken);
  } catch (err) {
    failed = whyOf(err);
    if (err instanceof oidc.ResponseBodyError && refuses(err))
      return { kind: "refused", detail: failed.detail };
  }
  const { id_token: idToken, refresh_token: next } = tokenAnswer() ?? {};
  const named = claimsIn(idToken);
  if (named && accountIdOf(provider, named, String(named.sub)) !== accountId)
    return { kind: "unknown", reason: "other_account", detail: null };
  if (typeof next === "string" && next) options.gotToken(next);
  if (!answer) return unknown(failed);
  const lacks =
    options.needsGroups &&
    answer.claims()?.[provider.groupsClaim] === undefined;
  if (lacks && !options.goesOn()) return unknown(failure("unreachable"));
  const sub = subOfRefresh(provider, answer, accountId);
  const result = await identityOf(provider, config, answer, sub, lacks);
  if (!result.ok) return unknown(result);
  const { groups } = result.identity;
  // No groups in the ID token of a provider whose userinfo was not asked says
  // nothing about the person.
  const read =
    options.needsGroups ||
    groups === "too-many" ||
    answer.claims()?.[provider.groupsClaim] !== undefined;
  return {
    kind: "groups",
    groups,
    groupsKey: read ? groupsKeyOf(provider) : null,
  };
}

// The configuration of one refresh. It keeps the token answer as it came: the
// library throws an answer away that fails one of its checks. It does not read
// the provider's keys: the ID token comes from the token endpoint itself over
// TLS, which proves its sender (OpenID Connect Core, 3.1.3.7).
function refreshConfig(provider: CompanyProvider, opened: oidc.Configuration) {
  const config = new oidc.Configuration(
    opened.serverMetadata(),
    provider.clientId,
    undefined,
    secretOf(provider),
  );
  config.timeout = TIMEOUT_SEC;
  let answer: Json | null = null;
  config[oidc.customFetch] = async (url, options) => {
    const response = await callProvider(url, options);
    // The first good answer is the token endpoint's.
    if (response.ok && !answer) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => null);
      if (isJson(body)) answer = body;
    }
    return response;
  };
  return { config, tokenAnswer: () => answer };
}

// What an ID token says, with no check of it.
function claimsIn(idToken: unknown): Json | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString(),
    );
    return isJson(claims) ? claims : null;
  } catch {
    return null;
  }
}

// With no ID token in the answer, the userinfo names the person. Entra's says
// no object id, and Entra always sends an ID token.
const subOfRefresh = (
  provider: CompanyProvider,
  answer: Tokens,
  accountId: string,
): string | null =>
  answer.claims()?.sub ?? (entraTenant(provider.issuer) ? null : accountId);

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
  const sub = subOfRefresh(provider, answer, accountId);
  const result = await identityOf(provider, config, answer, sub);
  if (result.ok && result.identity.accountId !== accountId)
    return failure("bad_token");
  return result;
}

const word = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

// The provider's permanent id of the person; null when an Entra token names no
// person of this tenant.
function accountIdOf(
  { issuer }: CompanyProvider,
  claims: Record<string, unknown>,
  sub: string,
): string | null {
  const tenant = entraTenant(issuer);
  if (!tenant) return sub;
  const oid = word(claims.oid)?.toLowerCase();
  return oid && word(claims.tid)?.toLowerCase() === tenant
    ? `${tenant}:${oid}`
    : null;
}

// `lacks`: whether the ID token misses something that the caller needs.
async function identityOf(
  provider: CompanyProvider,
  config: oidc.Configuration,
  answer: Tokens,
  sub: string | null,
  lacks?: boolean,
): Promise<ExchangeResult> {
  if (!sub) return failure("bad_token");
  const { issuer, groupsClaim } = provider;
  const tenant = entraTenant(issuer);
  let claims: Record<string, unknown> = { ...answer.claims() };
  // Okta's ID token has no email_verified. Entra's and Google's userinfo know
  // nothing that their ID token lacks.
  lacks ??=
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
  const accountId = accountIdOf(provider, claims, sub);
  if (!accountId) return failure("bad_token");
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
    endsAt: null,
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
