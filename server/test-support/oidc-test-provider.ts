// A small OpenID Connect provider for the company sign-in tests (task
// ab6183d8): discovery, keys, authorize, token and userinfo, with switches
// that make it misbehave.
//
// It opens no port. installProviders() puts it in front of globalThis.fetch, so
// the office reaches it at a real https address (https://acme.okta.com,
// https://accounts.google.com), and the office needs no switch that allows an
// http provider. A request to any other https host fails the test's sign-in
// with a network error and is listed in strayRequests.
//
// It checks what a real one checks: the registered redirect address, the
// client's secret, PKCE, one use per code and per refresh token.

import { createHash, randomBytes } from "crypto";

const b64 = (v: string | Uint8Array | ArrayBuffer) =>
  Buffer.from(v as Uint8Array).toString("base64url");

// The person whose session the browser has at the provider.
export interface TestPerson {
  sub: string;
  name?: string;
  email?: string;
  // Extra ID token and userinfo claims, over the standard ones.
  claims?: Record<string, unknown>;
}

export interface TokenError {
  error: string;
  description?: string;
  status?: number;
  // Entra's own numbers, beside the words.
  codes?: number[];
  // This text in place of the JSON of an error.
  text?: string;
}

export interface Faults {
  // Network error on every request, or on one endpoint only.
  down?: "all" | "token" | "userinfo" | "keys";
  // Fields over the discovery document.
  document?: Record<string, unknown>;
  // The provider sends the browser back with an error, not a code.
  authorizeError?: { error: string; description?: string };
  // The token endpoint refuses a code, or a refresh token.
  codeError?: TokenError;
  refreshError?: TokenError;
  noRefreshToken?: boolean;
  // Google: a refresh token only with prompt=consent.
  refreshTokenOnlyWithConsent?: boolean;
  // Google: a refresh gives no new refresh token, and the old one goes on.
  refreshKeepsToken?: boolean;
  // Claims over the ID token's (iss, aud, nonce, exp...). undefined drops one.
  idToken?: Record<string, unknown>;
  // Signed with a key that the keys endpoint does not list, or not signed.
  signature?: "unknown-key" | "none";
  // A refresh answers no ID token, or names another person.
  refreshWithoutIdToken?: boolean;
  refreshSub?: string;
  // Claims over the person's at a refresh, in the ID token and the userinfo.
  // undefined drops one.
  refreshClaims?: Record<string, unknown>;
  // The userinfo endpoint names another person.
  userinfoSub?: string;
}

export interface SeenRequest {
  endpoint: "discovery" | "keys" | "token" | "userinfo" | "other";
  params: URLSearchParams;
}

interface Grant {
  person: TestPerson;
  nonce: string | null;
  challenge: string | null;
  redirectUri: string;
  consent: boolean;
}

interface Key {
  kid: string;
  pair: CryptoKeyPair;
}
const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
async function newKey(kid: string): Promise<Key> {
  const pair = (await crypto.subtle.generateKey(RSA, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return { kid, pair };
}
// One pair of keys for the whole process: making one takes a while.
let keys: Promise<{ listed: Key; unlisted: Key }> | null = null;
const providerKeys = () =>
  (keys ??= Promise.all([newKey("key-1"), newKey("key-1")]).then(
    ([listed, unlisted]) => ({ listed, unlisted }),
  ));

export class OidcTestProvider {
  faults: Faults = {};
  scopesSupported: string[] = ["openid", "profile", "email", "offline_access"];
  // On the issuer's own host.
  tokenAddress: string;
  // Who is signed in at the provider in the test's browser.
  person: TestPerson = { sub: "person-1" };
  readonly requests: SeenRequest[] = [];
  // Set to a promise to hold every token answer until it settles.
  holdToken: Promise<void> | null = null;
  tokenRequestsHeld = 0;
  // The same for these two endpoints.
  hold: { discovery?: Promise<void>; userinfo?: Promise<void> } = {};
  requestsHeld = { discovery: 0, userinfo: 0 };

  private codes = new Map<string, Grant>();
  private refreshTokens = new Map<string, TestPerson>();
  private accessTokens = new Map<string, TestPerson>();

  constructor(
    readonly issuer: string,
    readonly clientId: string,
    public clientSecret: string,
    readonly redirectUri: string,
  ) {
    this.tokenAddress = `${issuer}/token`;
  }

  seen(endpoint: SeenRequest["endpoint"]): SeenRequest[] {
    return this.requests.filter((r) => r.endpoint === endpoint);
  }
  // The refresh tokens that still work.
  liveRefreshTokens(): string[] {
    return [...this.refreshTokens.keys()];
  }

  refreshTokensOf(sub: string): string[] {
    return [...this.refreshTokens]
      .filter(([, person]) => person.sub === sub)
      .map(([token]) => token);
  }
  // The company removed the person: their refresh tokens end.
  endRefreshTokensOf(sub: string): void {
    for (const token of this.refreshTokensOf(sub))
      this.refreshTokens.delete(token);
  }

  owns(url: URL): boolean {
    return url.origin === new URL(this.issuer).origin;
  }

  // What the provider does with the browser that opens `url`: the person is
  // signed in there already, so it goes straight back. Throws where a real
  // provider shows its own error page and nobody comes back.
  authorize(url: string): URL {
    const at = new URL(url);
    if (at.origin + at.pathname !== `${this.issuer}/authorize`)
      throw new Error(`not the authorization endpoint: ${at.pathname}`);
    const q = at.searchParams;
    if (q.get("client_id") !== this.clientId) throw new Error("unknown client");
    if (q.get("redirect_uri") !== this.redirectUri)
      throw new Error(`redirect address not registered`);
    if (q.get("response_type") !== "code") throw new Error("not the code flow");
    const scopes = (q.get("scope") ?? "").split(" ");
    if (!scopes.includes("openid")) throw new Error("no openid scope");
    for (const s of scopes)
      if (!this.scopesSupported.includes(s))
        throw new Error(`invalid_scope: ${s}`);
    // Okta stops a person at a page of its own there.
    if (q.has("prompt") && this.issuer !== "https://accounts.google.com")
      throw new Error("the browser stops at a page of the provider");
    const back = new URL(this.redirectUri);
    back.searchParams.set("state", q.get("state") ?? "");
    if (this.faults.authorizeError) {
      back.searchParams.set("error", this.faults.authorizeError.error);
      if (this.faults.authorizeError.description)
        back.searchParams.set(
          "error_description",
          this.faults.authorizeError.description,
        );
      return back;
    }
    if (q.get("code_challenge_method") !== "S256")
      throw new Error("no PKCE S256");
    const code = randomBytes(16).toString("hex");
    this.codes.set(code, {
      person: this.person,
      nonce: q.get("nonce"),
      challenge: q.get("code_challenge"),
      redirectUri: this.redirectUri,
      consent: (q.get("prompt") ?? "").split(" ").includes("consent"),
    });
    back.searchParams.set("code", code);
    return back;
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.href.startsWith(this.issuer)
      ? url.pathname.slice(
          new URL(this.issuer).pathname.replace(/\/$/, "").length,
        )
      : url.pathname;
    const params =
      req.method === "POST"
        ? new URLSearchParams(await req.text())
        : url.searchParams;
    const endpoint =
      url.href === this.tokenAddress
        ? "token"
        : ((
            {
              "/.well-known/openid-configuration": "discovery",
              "/keys": "keys",
              "/userinfo": "userinfo",
            } as const
          )[path] ?? "other");
    this.requests.push({ endpoint, params });
    if (this.faults.down === "all" || this.faults.down === endpoint)
      throw new TypeError("fetch failed");
    if (endpoint === "discovery" || endpoint === "userinfo") {
      this.requestsHeld[endpoint]++;
      await this.hold[endpoint];
      this.requestsHeld[endpoint]--;
    }
    switch (endpoint) {
      case "discovery":
        return Response.json({
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: this.tokenAddress,
          userinfo_endpoint: `${this.issuer}/userinfo`,
          jwks_uri: `${this.issuer}/keys`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: [
            "client_secret_basic",
            "client_secret_post",
          ],
          scopes_supported: this.scopesSupported,
          ...this.faults.document,
        });
      case "keys": {
        const { listed } = await providerKeys();
        const jwk = await crypto.subtle.exportKey("jwk", listed.pair.publicKey);
        return Response.json({
          keys: [{ ...jwk, kid: listed.kid, use: "sig", alg: "RS256" }],
        });
      }
      case "token":
        if (this.holdToken) {
          this.tokenRequestsHeld++;
          await this.holdToken;
          this.tokenRequestsHeld--;
        }
        return this.token(req, params);
      case "userinfo": {
        const bearer = req.headers.get("authorization")?.slice(7) ?? "";
        const person = this.accessTokens.get(bearer);
        if (!person) return new Response(null, { status: 401 });
        return Response.json({
          sub: this.faults.userinfoSub ?? person.sub,
          ...claimsOf(person),
        });
      }
      default:
        return new Response("not found", { status: 404 });
    }
  }

  private clientOk(req: Request, params: URLSearchParams): boolean {
    const auth = req.headers.get("authorization");
    if (auth?.startsWith("Basic ")) {
      const [id, secret] = Buffer.from(auth.slice(6), "base64")
        .toString()
        .split(":")
        .map((v) => decodeURIComponent(v.replace(/\+/g, " ")));
      return id === this.clientId && secret === this.clientSecret;
    }
    return (
      params.get("client_id") === this.clientId &&
      params.get("client_secret") === this.clientSecret
    );
  }

  private async token(
    req: Request,
    params: URLSearchParams,
  ): Promise<Response> {
    const refuse = (e: TokenError) =>
      e.text === undefined
        ? Response.json(
            {
              error: e.error,
              error_description: e.description,
              error_codes: e.codes,
            },
            { status: e.status ?? 400 },
          )
        : new Response(e.text, { status: e.status ?? 400 });
    if (!this.clientOk(req, params))
      return refuse({
        error: "invalid_client",
        description: "The client secret is not valid.",
        status: 401,
      });
    const grantType = params.get("grant_type");
    if (grantType === "authorization_code") {
      if (this.faults.codeError) return refuse(this.faults.codeError);
      const code = params.get("code") ?? "";
      const grant = this.codes.get(code);
      this.codes.delete(code);
      const verifier = params.get("code_verifier") ?? "";
      if (
        !grant ||
        params.get("redirect_uri") !== grant.redirectUri ||
        b64(createHash("sha256").update(verifier).digest()) !== grant.challenge
      )
        return refuse({ error: "invalid_grant" });
      return this.answer(grant.person, {
        nonce: grant.nonce,
        idToken: true,
        refreshToken:
          !this.faults.noRefreshToken &&
          (!this.faults.refreshTokenOnlyWithConsent || grant.consent),
      });
    }
    if (grantType === "refresh_token") {
      if (this.faults.refreshError) return refuse(this.faults.refreshError);
      const token = params.get("refresh_token") ?? "";
      const person = this.refreshTokens.get(token);
      if (!person) return refuse({ error: "invalid_grant" });
      const keeps = this.faults.refreshKeepsToken === true;
      if (!keeps) this.refreshTokens.delete(token);
      const { refreshSub, refreshClaims } = this.faults;
      const named = refreshClaims
        ? { ...person, claims: { ...person.claims, ...refreshClaims } }
        : person;
      return this.answer(refreshSub ? { ...named, sub: refreshSub } : named, {
        nonce: null,
        idToken: !this.faults.refreshWithoutIdToken,
        refreshToken: !keeps,
      });
    }
    return refuse({ error: "unsupported_grant_type" });
  }

  private async answer(
    person: TestPerson,
    o: { nonce: string | null; idToken: boolean; refreshToken: boolean },
  ): Promise<Response> {
    const accessToken = `at-${randomBytes(16).toString("hex")}`;
    this.accessTokens.set(accessToken, person);
    const body: Record<string, unknown> = {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3600,
    };
    if (o.refreshToken) {
      const token = `rt-${randomBytes(16).toString("hex")}`;
      this.refreshTokens.set(token, person);
      body.refresh_token = token;
    }
    if (o.idToken) {
      const now = Math.floor(Date.now() / 1000);
      body.id_token = await this.sign({
        iss: this.issuer,
        aud: this.clientId,
        sub: person.sub,
        iat: now,
        exp: now + 3600,
        ...(o.nonce === null ? {} : { nonce: o.nonce }),
        ...claimsOf(person),
        ...this.faults.idToken,
      });
    }
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  }

  private async sign(claims: Record<string, unknown>): Promise<string> {
    const { listed, unlisted } = await providerKeys();
    if (this.faults.signature === "none")
      return `${b64(JSON.stringify({ alg: "none" }))}.${b64(JSON.stringify(claims))}.`;
    const key = this.faults.signature === "unknown-key" ? unlisted : listed;
    const head = b64(JSON.stringify({ alg: "RS256", kid: key.kid }));
    const text = `${head}.${b64(JSON.stringify(claims))}`;
    const sig = await crypto.subtle.sign(
      RSA.name,
      key.pair.privateKey,
      new TextEncoder().encode(text),
    );
    return `${text}.${b64(sig)}`;
  }
}

function claimsOf(person: TestPerson): Record<string, unknown> {
  return {
    ...(person.name ? { name: person.name } : {}),
    ...(person.email ? { email: person.email } : {}),
    ...person.claims,
  };
}

let realFetch: typeof fetch | null = null;
let installed: OidcTestProvider[] = [];
// https requests that no installed provider owns. Loopback goes through.
export const strayRequests: string[] = [];

export function installProviders(...providers: OidcTestProvider[]): void {
  installed = providers;
  if (realFetch) return;
  realFetch = globalThis.fetch;
  const real = realFetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const provider = installed.find((p) => p.owns(url));
      if (provider) return provider.handle(new Request(input, init));
      if (["127.0.0.1", "localhost"].includes(url.hostname))
        return real(input, init);
      strayRequests.push(url.href);
      throw new TypeError("fetch failed");
    },
    { preconnect: real.preconnect },
  ) as typeof fetch;
}

export function removeProviders(): void {
  if (realFetch) globalThis.fetch = realFetch;
  realFetch = null;
  installed = [];
  strayRequests.length = 0;
}
