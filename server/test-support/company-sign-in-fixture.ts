// Shared set-up for the company sign-in tests (task ab6183d8): an office at an
// https Public URL, a test provider (oidc-test-provider.ts), and a browser with
// its own cookie jar. Call resetCompanyFixture() from afterEach.

import { expect, setSystemTime } from "bun:test";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import type { SeededIdentity, TestServer } from "./harness.ts";
import { handleSignInLink } from "../admin-socket.ts";
import {
  ORIGIN,
  acceptForm,
  api,
  code,
  fx,
  office,
  resetEmailFixture,
} from "./email-sign-in-fixture.ts";
import {
  INVITE_TTL_MS,
  acceptInvite,
  mintInvite,
  sessionCookieName,
  validateSession,
} from "../auth.ts";
import { getUserById, getUserByName } from "../users.ts";
import {
  _testResetCompanyChecks,
  companyCheckTurn,
  startCompanyChecks,
} from "../company-sign-in/check.ts";
import type { Standing } from "../company-sign-in/rules.ts";
import {
  _testSetCompanySignInReady,
  companySignInReady,
} from "../../shared/company-sign-in.ts";
import type { SessionContext } from "../../shared/types.ts";
import type {
  CompanyAccessChangeWire,
  CompanyAccessWire,
  CompanyAccountRes,
  CompanyNoticeWire,
  CompanySignInReq,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import {
  OidcTestProvider,
  installProviders,
  removeProviders,
  type TestPerson,
} from "./oidc-test-provider.ts";

export const CALLBACK = `${ORIGIN}/auth/company/callback`;
export const SECRET = "company-SECRET-41c9e0";
export const OKTA = "https://acme.okta.com";
export const GOOGLE = "https://accounts.google.com";
export const TENANT = "3f1c0a52-7a41-4a8e-9d55-0c2b6a1e7f10";
export const ENTRA = `https://login.microsoftonline.com/${TENANT}/v2.0`;

export async function resetCompanyFixture(): Promise<void> {
  _testResetCompanyChecks();
  _testSetCompanySignInReady(null);
  removeProviders();
  await resetEmailFixture();
}

// The first office and the first keys of a process take far longer than the
// next ones. For beforeAll, so that no case pays for them.
export async function warmUp(): Promise<void> {
  await liveOffice();
  await resetCompanyFixture();
}

export function newProvider(
  issuer = OKTA,
  over: { clientId?: string; secret?: string } = {},
): OidcTestProvider {
  const p = new OidcTestProvider(
    issuer,
    over.clientId ?? "office-client",
    over.secret ?? SECRET,
    CALLBACK,
  );
  if (issuer === GOOGLE) p.scopesSupported = ["openid", "email", "profile"];
  return p;
}

export function requestOf(
  p: OidcTestProvider,
  over: Partial<CompanySignInReq> = {},
): CompanySignInReq {
  return {
    issuer: p.issuer,
    clientId: p.clientId,
    clientSecret: p.clientSecret,
    ...(p.issuer === GOOGLE ? { domain: "acme.example" } : {}),
    ...over,
  };
}

// The path and query a Location or a link names on this office, or null when
// a browser would leave the office.
export function officePath(location: string | null): string | null {
  if (location === null) return null;
  const url = new URL(location, ORIGIN);
  return url.origin === ORIGIN ? url.pathname + url.search : null;
}

// A browser: it keeps the cookies the office sets, and sends no Origin on a
// GET, as a real one that comes back from the provider.
export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(
    private srv: TestServer,
    session?: string,
  ) {
    if (session) this.cookies.set(sessionCookieName(), session);
  }
  // The same browser after the office restarted.
  at(srv: TestServer): Browser {
    const b = new Browser(srv);
    for (const [k, v] of this.cookies) b.cookies.set(k, v);
    return b;
  }

  keep(res: Response): Response {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1);
      const dead = attrs.some((a) => /^\s*max-age=(0|-\d+)\s*$/i.test(a));
      if (dead || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Connection", "close");
    if (this.cookies.size > 0)
      headers.set(
        "Cookie",
        [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      );
    return this.keep(
      await fetch(`${this.srv.baseUrl}${path}`, {
        ...init,
        headers,
        redirect: "manual",
      }),
    );
  }
  get(path: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.request(path, { headers: { Accept: "text/html", ...headers } });
  }
  post(path: string, body?: unknown, origin = ORIGIN): Promise<Response> {
    return this.request(path, {
      method: "POST",
      headers: {
        Origin: origin,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  // The value of the session cookie; empty when it has none.
  get session(): string {
    return this.cookies.get(sessionCookieName()) ?? "";
  }
  // Who this browser is signed in as.
  user(): string | null {
    const raw = this.cookies.get(sessionCookieName());
    return raw ? (validateSession(raw)?.username ?? null) : null;
  }
  // The cookies that are not a session's: the pending sign-in.
  pending(): string[] {
    return [...this.cookies.keys()].filter((k) => k !== sessionCookieName());
  }

  // The provider's half: opens the address there and returns the path of the
  // office that the provider sends the browser back to.
  back(p: OidcTestProvider, address: string | null): string {
    expect(address).toBeTruthy();
    const url = p.authorize(address!);
    return url.pathname + url.search;
  }
  // The wall's link, up to the way back.
  async start(p: OidcTestProvider, next = "/"): Promise<string> {
    const res = await this.get(
      `/auth/company?next=${encodeURIComponent(next)}`,
    );
    expect(res.status).toBe(303);
    return this.back(p, res.headers.get("location"));
  }
  // The whole sign-in from the wall's link.
  async signIn(p: OidcTestProvider, next = "/"): Promise<Response> {
    return this.get(await this.start(p, next));
  }
}

export function putSettings(
  srv: TestServer,
  owner: SeededIdentity,
  body: unknown,
) {
  return api(srv, "/api/company-sign-in", {
    method: "PUT",
    session: owner.rawSessionId,
    body,
  });
}
export function putEnabled(
  srv: TestServer,
  owner: SeededIdentity,
  enabled: boolean,
  confirm?: unknown,
) {
  return api(srv, "/api/company-sign-in/enabled", {
    method: "PUT",
    session: owner.rawSessionId,
    body: { enabled, ...(confirm === undefined ? {} : { confirm }) },
  });
}
// Who may come in: the values that the page has now, with `over` in them.
export async function putAccess(
  srv: TestServer,
  owner: SeededIdentity,
  over: Partial<Record<keyof CompanyAccessWire | "confirm", unknown>> = {},
) {
  const { chosen: _chosen, ...now } = (await settings(srv, owner)).access;
  return api(srv, "/api/company-sign-in/access", {
    method: "PUT",
    session: owner.rawSessionId,
    body: { ...now, ...over },
  });
}
// What a 409 "changes_access" says; null for any other answer.
export const changesOf = (
  r: Awaited<ReturnType<typeof api>>,
): CompanyAccessChangeWire | null =>
  code(r) === "changes_access"
    ? (r.body.error as { changes: CompanyAccessChangeWire }).changes
    : null;
// The same, with the click that confirms what it does to the members.
export async function chooseAccess(
  srv: TestServer,
  owner: SeededIdentity,
  over: Partial<CompanyAccessWire>,
): Promise<void> {
  let r = await putAccess(srv, owner, over);
  const confirm = changesOf(r);
  if (confirm) r = await putAccess(srv, owner, { ...over, confirm });
  if (r.status !== 200)
    throw new Error(`access PUT: ${r.status} ${String(code(r))}`);
}
export async function settings(
  srv: TestServer,
  owner: SeededIdentity,
): Promise<CompanySignInWire> {
  const r = await api(srv, "/api/company-sign-in", {
    session: owner.rawSessionId,
  });
  expect(r.status).toBe(200);
  return r.body as unknown as CompanySignInWire;
}

// Runs Test sign-in in the owner's browser; the result is in settings().test.
export async function runTest(
  srv: TestServer,
  owner: SeededIdentity,
  p: OidcTestProvider,
): Promise<Response> {
  const b = new Browser(srv, owner.rawSessionId);
  const res = await b.post("/api/company-sign-in/test");
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  return b.get(b.back(p, url));
}

// Saves the provider, tests it, lets everyone in whom it lets in when nobody
// chose yet, and turns the switch on. A first sign-in makes nobody there:
// company-sign-in-new-member.test.ts turns that on.
export async function goLive(
  srv: TestServer,
  owner: SeededIdentity,
  p: OidcTestProvider,
  over: Partial<CompanySignInReq> = {},
): Promise<void> {
  const put = await putSettings(srv, owner, requestOf(p, over));
  if (put.status !== 200)
    throw new Error(`settings PUT: ${put.status} ${String(code(put))}`);
  await runTest(srv, owner, p);
  const test = (await settings(srv, owner)).test;
  if (!test?.ok) throw new Error(`test failed: ${JSON.stringify(test)}`);
  if (!(await settings(srv, owner)).access.chosen)
    await chooseAccess(srv, owner, {
      allowedGroups: null,
      autoMembers: false,
    });
  const on = await putEnabled(srv, owner, true);
  if (on.status !== 200)
    throw new Error(`enable: ${on.status} ${String(code(on))}`);
}

// Owner Morgan's office with mail (for the members' addresses), and the
// feature shown.
export async function shownOffice(
  opts: Parameters<typeof office>[0] = {},
): Promise<{ srv: TestServer; owner: SeededIdentity }> {
  const made = await office({ switchOn: false, ...opts });
  _testSetCompanySignInReady(true);
  expect(companySignInReady()).toBe(true);
  return made;
}

// The same, with company sign-in live at `p`. The owner's test signs in at the
// provider as an account that no member has.
export async function liveOffice(
  p: OidcTestProvider = newProvider(),
  opts: Parameters<typeof office>[0] = {},
): Promise<{ srv: TestServer; owner: SeededIdentity; p: OidcTestProvider }> {
  installProviders(p);
  const made = await shownOffice(opts);
  p.person = {
    sub: "it-admin",
    email: "it-admin@acme.example",
    claims: {
      hd: "acme.example",
      email_verified: true,
      tid: TENANT,
      oid: "oid-it-admin",
    },
  };
  await goLive(made.srv, made.owner, p);
  p.requests.length = 0;
  return { ...made, p };
}

export async function account(
  srv: TestServer,
  session: string,
  name: string,
): Promise<CompanyAccountRes> {
  const r = await api(
    srv,
    `/api/users/${encodeURIComponent(name)}/company-account`,
    { session },
  );
  expect(r.status).toBe(200);
  return r.body as unknown as CompanyAccountRes;
}

// Connect company account in the member's own browser, up to the page that
// names the account. Nothing is connected yet.
export async function bringAccount(
  srv: TestServer,
  session: string,
  name: string,
  p: OidcTestProvider,
): Promise<Response> {
  const b = new Browser(srv, session);
  const res = await b.post(
    `/api/users/${encodeURIComponent(name)}/company-account/connect`,
  );
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  return b.get(b.back(p, url));
}
// The account that waits for the click, as the page reads it.
export async function offered(
  srv: TestServer,
  session: string,
  name: string,
): Promise<CompanyAccountRes["offered"]> {
  return (await account(srv, session, name)).offered;
}
// The click on "Connect this account": [status, code].
export async function confirmOffer(
  srv: TestServer,
  session: string,
  name: string,
  offer: unknown,
): Promise<[number, unknown]> {
  const r = await api(
    srv,
    `/api/users/${encodeURIComponent(name)}/company-account/confirm`,
    { method: "POST", session, body: { offer } },
  );
  return [r.status, code(r)];
}
export async function connect(
  srv: TestServer,
  session: string,
  name: string,
  p: OidcTestProvider,
): Promise<void> {
  await bringAccount(srv, session, name, p);
  const offer = await offered(srv, session, name);
  expect(await confirmOffer(srv, session, name, offer?.id)).toEqual([
    204,
    undefined,
  ]);
}

// One more session of a member, by a sign-in link.
export async function anotherSession(name: string): Promise<string> {
  const mint = await mintInvite({
    userId: idOf(name),
    createdBy: null,
    kind: "owner",
    ttlMs: INVITE_TTL_MS,
    callerSessionIdHash: null,
  });
  if (!mint.ok) throw new Error(`mint: ${mint.error}`);
  const acc = await acceptInvite(mint.rawToken, { userAgent: "test" });
  if (!acc.ok) throw new Error(`accept: ${acc.error}`);
  return acc.rawSessionId;
}

// Opens a link in a new browser.
export async function accept(srv: TestServer, token: string): Promise<Browser> {
  const b = new Browser(srv);
  b.keep(await acceptForm(srv, token));
  return b;
}
// The token of a link that the admin socket makes.
export async function adminLink(name: string): Promise<string> {
  const res = await handleSignInLink({ name }, undefined);
  const { url } = (await res.json()) as { url: string };
  return officePath(url)!.slice("/i/".length);
}
export async function adminSession(
  srv: TestServer,
  name: string,
): Promise<string> {
  return (await accept(srv, await adminLink(name))).session;
}

export const idOf = (name: string) => getUserByName(name)!.id;

// ---- The check ----

// A person whom each kind of provider names well.
export const staff = (sub: string): TestPerson => ({
  sub,
  name: sub,
  email: `${sub}@acme.example`,
  claims: {
    email_verified: true,
    hd: "acme.example",
    tid: TENANT,
    oid: `oid-${sub}`,
    groups: ["staff"],
  },
});

// A live office whose members `names` are connected, each to the account of
// staff(<name in lower case>). `people` are the provider's own records: a test
// changes a person there.
export async function connectedOffice(
  names: string[],
  p: OidcTestProvider = newProvider(),
  opts: Parameters<typeof office>[0] = {},
) {
  const made = await liveOffice(p, opts);
  const sessions: Record<string, string> = {};
  const people: Record<string, TestPerson> = {};
  for (const name of names) {
    sessions[name] = (await made.srv.seedMember(name)).rawSessionId;
    people[name] = p.person = staff(name.toLowerCase());
    await connect(made.srv, sessions[name], name, p);
  }
  p.requests.length = 0;
  return { ...made, sessions, people };
}

export const later = (minutes: number) =>
  setSystemTime(new Date(Date.now() + minutes * 60_000));
// One turn of the check's timer, `minutes` from now. After 16 minutes every
// connected member is due.
export async function turnAfter(minutes: number): Promise<void> {
  later(minutes);
  await companyCheckTurn();
}

export async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await Bun.sleep(5);
  }
  throw new Error("it never came");
}

// Starts the checks as a boot does (the harness does not), and lists each
// reported change: name, before, now.
type Change = [string | undefined, Standing | null, Standing];
export function startChecks(): Change[] {
  const changes: Change[] = [];
  startCompanyChecks({
    standingChanged: (userId, now, before) =>
      void changes.push([getUserById(userId)?.name, before, now]),
    settled: () => {},
  });
  return changes;
}

// The refresh tokens of the person that the office holds, of those that work.
export function heldTokens(
  srv: TestServer,
  p: OidcTestProvider,
  sub: string,
): string[] {
  const files = storedFiles(srv);
  return p
    .refreshTokensOf(sub)
    .filter((token) => files.some(({ text }) => text.includes(token)));
}

// What the office tells the page of this session to do (SessionContext).
export type Socket = Awaited<ReturnType<TestServer["connectWs"]>>;
export const noticesOn = (socket: Socket): (CompanyNoticeWire | null)[] =>
  (socket.messages as { type: string; context: SessionContext }[])
    .filter((m) => m.type === "session_context")
    .map((m) => m.context.companyNotice ?? null);
export async function notice(
  srv: TestServer,
  session: string,
): Promise<CompanyNoticeWire | null> {
  const socket = await srv.connectWs(session);
  await socket.waitFor("session_context");
  socket.close();
  return noticesOn(socket)[0];
}

export const signedIn = (session: string): string | null =>
  validateSession(session)?.username ?? null;

// Every file under the company sign-in folder, by path: path from the state
// root, mode and text.
export function storedFiles(
  srv: TestServer,
): { path: string; mode: number; text: string }[] {
  const dir = join(srv.stateRoot, "company-sign-in");
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const file = join(e.parentPath, e.name);
      return {
        path: file.slice(srv.stateRoot.length + 1),
        mode: statSync(file).mode & 0o777,
        text: readFileSync(file, "utf8"),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export { ORIGIN, api, code, fx };
