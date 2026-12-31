// Company sign-in, the way in (task ab6183d8, part 1): the wall's link, the
// provider, the callback, and who the person is.
//
// What this freezes:
//   - an account opens only the member who holds it, or a member whose address
//     the provider calls verified; else nobody, and nobody is made;
//   - a callback counts only in the browser that started it, once, for ten
//     minutes, for the provider it started with; a refused one calls nobody;
//   - an answer for the phone app goes on to the app only, and changes nothing;
//   - no session gives way to another person's;
//   - the browser ends on a page of this office, whatever `next` says;
//   - a connected member has no other way in, and a failed write, a damaged
//     file or a removal lets nobody in.
//
// The decisions themselves are searched in formal/company-sign-in; this file
// proves that the routes ask them. Zero LLM.

import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { handleRevoke } from "../admin-socket.ts";
import {
  ADMIN_CLI_CREATED_BY,
  INVITE_TTL_MS,
  listActiveSessionsForUserId,
  mintInvite,
  sessionCookieName,
} from "../auth.ts";
import { BACKUP_EXCLUSIONS } from "../backup-exclusions.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import { MOVE_CARRIED_UNITS } from "../office-move-scope.ts";
import { listUsers } from "../users.ts";
import type { SeededIdentity, TestServer } from "./harness.ts";
import {
  MIN,
  acceptForm,
  confirmedMember,
  hasEmailForm,
  mailsTo,
  pendingMember,
  setEmail,
  setSwitch,
  tokenOf,
  wallAndWait,
} from "./email-sign-in-fixture.ts";
import {
  Browser,
  ENTRA,
  GOOGLE,
  OKTA,
  ORIGIN,
  SECRET,
  TENANT,
  account,
  adminSession,
  api,
  code,
  confirmOffer,
  connect,
  goLive,
  idOf,
  liveOffice,
  newProvider,
  offered,
  officePath,
  resetCompanyFixture,
  settings,
  signedIn,
  storedFiles,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { mintExpiredLink } from "./member-link.ts";
import { submitLook } from "./preauth-buttons.ts";
import {
  installProviders,
  type OidcTestProvider,
  type TestPerson,
} from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const ANNA = "anna@acme.example";
const person = (
  sub: string,
  claims: Record<string, unknown> = { email_verified: true },
  email = `${sub}@acme.example`,
): TestPerson => ({ sub, name: sub, email, claims });

// An office where Anna's member holds the account "anna".
async function withAnna(p?: OidcTestProvider): Promise<{
  srv: TestServer;
  owner: SeededIdentity;
  p: OidcTestProvider;
  anna: string;
}> {
  const made = await liveOffice(p);
  const anna = (await made.srv.seedMember("Anna")).rawSessionId;
  made.p.person = person("anna");
  await connect(made.srv, anna, "Anna", made.p);
  made.p.requests.length = 0;
  return { ...made, anna };
}

describe("company sign-in: who the person is", () => {
  it("links an added member by a verified address, and knows the account from then on", async () => {
    const { srv, owner, p } = await liveOffice();
    const id = await pendingMember(srv, owner, "Anna", ANNA);
    p.person = person("anna");
    const b = new Browser(srv);
    const res = await b.signIn(p, "/agents?room=1");
    expect(res.status).toBe(303);
    expect(officePath(res.headers.get("location"))).toBe("/agents?room=1");
    expect(b.user()).toBe("Anna");
    expect(b.pending()).toEqual([]);
    expect(listUsers().find((u) => u.id === id)?.pendingSignIn).toBeFalsy();
    expect(listActiveSessionsForUserId(id).map((s) => s.source)).toEqual([
      "company",
    ]);
    expect(await account(srv, owner.rawSessionId, "Anna")).toMatchObject({
      connected: true,
      email: ANNA,
    });

    // The address no longer matters.
    p.person = person("anna", {}, "anna.married@acme.example");
    const again = new Browser(await srv.restart());
    await again.signIn(p);
    expect(again.user()).toBe("Anna");
  });

  it("links nobody by an address that is not verified, not confirmed, or an owner's", async () => {
    const { srv, owner, p } = await liveOffice();
    await confirmedMember(srv, owner, "Cleo", "cleo@acme.example");
    // Signed in before, and the owner typed an address nobody confirmed.
    await srv.seedMember("Dana");
    await api(srv, "/api/users/Dana/email", {
      method: "PUT",
      session: owner.rawSessionId,
      body: { email: "dana@acme.example" },
    });
    const before = listUsers().map((u) => u.name);
    const signIn = async (who: TestPerson) => {
      p.person = who;
      const b = new Browser(srv);
      const res = await b.signIn(p);
      return [b.user(), res.status < 500];
    };
    const verified = { email_verified: true };
    for (const [email, claims] of [
      ["cleo@acme.example", {}],
      ["cleo@acme.example", { email_verified: false }],
      ["cleo@acme.example", { email_verified: "false" }],
      ["dana@acme.example", verified],
      // Morgan is the owner.
      ["morgan@example.com", verified],
      ["stranger@acme.example", verified],
    ] as const)
      expect({
        email,
        claims,
        got: await signIn(person("x", claims, email)),
      }).toEqual({ email, claims, got: [null, true] });
    expect(listUsers().map((u) => u.name)).toEqual(before);
    expect(await signIn(person("x", verified, "Cleo@ACME.example"))).toEqual([
      "Cleo",
      true,
    ]);
  });

  it("knows an Entra person by tenant and object id, not by sub", async () => {
    const p = newProvider(ENTRA);
    const { srv } = await liveOffice(p);
    const anna = (await srv.seedMember("Anna")).rawSessionId;
    const claims = { tid: TENANT, oid: "oid-anna" };
    p.person = person("sub-of-this-app", claims);
    await connect(srv, anna, "Anna", p);
    const signIn = async (who: TestPerson) => {
      p.person = who;
      const b = new Browser(srv);
      await b.signIn(p);
      return b.user();
    };
    expect(await signIn(person("sub-of-a-new-app", claims))).toBe("Anna");
    expect(
      await signIn(person("sub-of-this-app", { ...claims, oid: "oid-bo" })),
    ).toBeNull();
    // Another tenant's token, and one that names no person.
    expect(
      await signIn(person("s", { ...claims, tid: "another-tenant" })),
    ).toBeNull();
    expect(await signIn(person("sub-of-this-app", { tid: TENANT }))).toBeNull();
  });

  it("asks Google once more for a refresh token, only when it holds none", async () => {
    const p = newProvider(GOOGLE);
    const { srv, owner } = await liveOffice(p);
    await pendingMember(srv, owner, "Anna", ANNA);
    p.person = person("anna", { email_verified: true, hd: "acme.example" });
    p.faults = { refreshTokenOnlyWithConsent: true };
    const b = new Browser(srv);
    const first = await b.signIn(p);
    expect(b.user()).toBeNull();
    const again = first.headers.get("location");
    expect(new URL(again!).searchParams.get("prompt")).toBe("consent");
    await b.get(b.back(p, again));
    expect(b.user()).toBe("Anna");

    // It holds one now.
    const other = new Browser(srv);
    await other.signIn(p);
    expect(other.user()).toBe("Anna");

    // But none of another client of the same company.
    const next = newProvider(GOOGLE, { clientId: "next-client" });
    next.person = person("it-admin", {
      email_verified: true,
      hd: "acme.example",
    });
    installProviders(next);
    await goLive(srv, owner, next);
    next.person = p.person;
    next.faults = { refreshTokenOnlyWithConsent: true };
    const later = await new Browser(srv).signIn(next);
    expect(
      new URL(later.headers.get("location")!).searchParams.get("prompt"),
    ).toBe("consent");
    installProviders(p);
    await goLive(srv, owner, p);

    // Google gives none, also after consent: no loop.
    await pendingMember(srv, owner, "Bo", "bo@acme.example");
    p.person = person("bo", { email_verified: true, hd: "acme.example" });
    p.faults = { noRefreshToken: true };
    const c = new Browser(srv);
    const asked = (await c.signIn(p)).headers.get("location");
    const end = await c.get(c.back(p, asked));
    expect(end.headers.get("location")).toBeNull();
    expect(c.user()).toBeNull();
  });

  it("lets nobody of another Google domain in", async () => {
    const p = newProvider(GOOGLE);
    const { srv, owner } = await liveOffice(p);
    await pendingMember(srv, owner, "Anna", ANNA);
    const signIn = async (hd: string | undefined) => {
      p.person = person("anna", { email_verified: true, hd });
      const b = new Browser(srv);
      await b.signIn(p);
      return b.user();
    };
    expect(await signIn("evil.example")).toBeNull();
    expect(await signIn(undefined)).toBeNull();
    expect(await signIn("acme.example")).toBe("Anna");
  });
});

describe("company sign-in: the callback", () => {
  // Each case changes one thing between the start and the way back. The office
  // must refuse it before it calls the provider.
  type Setup = Awaited<ReturnType<typeof withAnna>>;
  const refused: [
    string,
    (s: Setup, b: Browser, back: string) => Promise<[Browser, string]>,
  ][] = [
    [
      "in a browser that did not start it",
      async ({ srv }, _b, back) => [new Browser(srv), back],
    ],
    [
      "in a browser that started its own",
      async ({ srv, p }, _b, back) => {
        const victim = new Browser(srv);
        await victim.start(p);
        return [victim, back];
      },
    ],
    [
      "with a changed cookie",
      async (_s, b, back) => {
        const [name] = b.pending();
        const value = b.cookies.get(name)!;
        const at = Math.floor(value.length / 2);
        const other = value[at] === "A" ? "B" : "A";
        b.cookies.set(name, value.slice(0, at) + other + value.slice(at + 1));
        return [b, back];
      },
    ],
    [
      "after ten minutes",
      async (_s, b, back) => {
        setSystemTime(new Date(Date.now() + 10 * MIN + 1000));
        return [b, back];
      },
    ],
    [
      "after a restart",
      async ({ srv }, b, back) => [b.at(await srv.restart()), back],
    ],
    [
      "after the provider changed",
      async ({ srv, owner, p }, b, back) => {
        const next = newProvider(OKTA, { clientId: "next-client" });
        next.person = person("it-admin");
        installProviders(next);
        await goLive(srv, owner, next);
        installProviders(p);
        p.requests.length = 0;
        return [b, back];
      },
    ],
    [
      "after company sign-in went off",
      async ({ srv, owner }, b, back) => {
        await api(srv, "/api/company-sign-in/enabled", {
          method: "PUT",
          session: owner.rawSessionId,
          body: { enabled: false },
        });
        return [b, back];
      },
    ],
  ];
  it.each(refused)(
    "refuses one %s, and calls nobody",
    async (_what, change) => {
      const s = await withAnna();
      const own = new Browser(s.srv);
      const [b, back] = await change(s, own, await own.start(s.p));
      const res = await b.get(back);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(b.user()).toBeNull();
      expect(s.p.seen("token")).toEqual([]);
    },
  );

  it("signs nobody in when company sign-in went off while the provider answered", async () => {
    const { srv, owner, p } = await withAnna();
    const b = new Browser(srv);
    const back = await b.start(p);
    let release = () => {};
    p.holdToken = new Promise((done) => (release = done));
    const landing = b.get(back);
    while (p.tokenRequestsHeld < 1) await Bun.sleep(5);
    const off = await api(srv, "/api/company-sign-in/enabled", {
      method: "PUT",
      session: owner.rawSessionId,
      body: { enabled: false },
    });
    expect(off.status).toBe(200);
    release();
    expect((await landing).status).toBe(409);
    expect(b.user()).toBeNull();
  });

  it("takes each one once", async () => {
    const { srv, p } = await withAnna();
    const b = new Browser(srv);
    const back = await b.start(p);
    const cookies = new Map(b.cookies);
    await b.get(back);
    expect(b.user()).toBe("Anna");
    // The code is spent at the provider, so an old cookie brings nothing.
    const replay = new Browser(srv);
    for (const [k, v] of cookies) replay.cookies.set(k, v);
    await replay.get(back);
    expect(replay.user()).toBeNull();
  });

  it("signs nobody in with an ID token that the provider did not sign", async () => {
    const { srv, p } = await withAnna();
    p.faults = { signature: "unknown-key" };
    const b = new Browser(srv);
    await b.signIn(p);
    expect(b.user()).toBeNull();
    p.faults = {};
    await b.signIn(p);
    expect(b.user()).toBe("Anna");
  });

  it("keeps the provider's own words off the public page", async () => {
    const { srv, p } = await withAnna();
    p.faults = {
      authorizeError: { error: "access_denied", description: "AADSTS50105 x" },
    };
    const b = new Browser(srv);
    const res = await b.signIn(p);
    expect(res.status).toBeLessThan(500);
    expect(await res.text()).not.toContain("AADSTS");
    expect(b.user()).toBeNull();
  });

  it("never replaces the session of another member, also not by a person with no member", async () => {
    const { srv, p } = await withAnna();
    const bo = (await srv.seedMember("Bo")).rawSessionId;
    const members = listUsers().length;
    for (const sub of ["anna", "a-stranger"]) {
      p.person = person(sub);
      const b = new Browser(srv, bo);
      const res = await b.signIn(p);
      expect([sub, res.status, b.user()]).toEqual([sub, 409, "Bo"]);
    }
    expect(listUsers()).toHaveLength(members);
    // Anna's own session is fine: a sign-in again.
    p.person = person("anna");
    const b = new Browser(srv);
    await b.signIn(p);
    expect((await b.signIn(p)).status).toBe(303);
    expect(b.user()).toBe("Anna");
  });

  it("ends on a page of this office, whatever the link says", async () => {
    const { srv, p } = await withAnna();
    const landing = async (next: string) => {
      const b = new Browser(srv);
      const res = await b.signIn(p, next);
      expect(b.user()).toBe("Anna");
      return officePath(res.headers.get("location"));
    };
    const app = "/auth/app?app=x&r=%2Fa%3Fb%3D1";
    expect(await landing(app)).toBe(app);
    for (const next of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/.//evil.example",
      "/x/..//evil.example",
      "javascript:alert(1)",
      `/${"a".repeat(2048)}`,
      // Each would start or end a sign-in.
      "/auth/company?next=%2F",
      "/auth/logout",
    ])
      expect([next, await landing(next)]).toEqual([next, "/"]);
  }, 20_000);

  it("leads on an expired invite link: its button is filled, the renewal button beside it quiet", async () => {
    const { srv } = await liveOffice();
    const { rawToken } = await mintExpiredLink("Ines");
    const res = await srv.http(`/i/${rawToken}`);
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(html).toMatch(/<a class="primary" href="\/auth\/company\?/);
    // Company sign-in alone, not the email form, makes the other one quiet.
    expect(hasEmailForm(html)).toBe(false);
    expect(submitLook(html, "/auth/invite-renewal")).toBe("quiet");
  });

  it("holds back a flood: 20 exchanges at once, 300 callbacks a minute", async () => {
    const { srv, p } = await withAnna();
    const browsers = Array.from({ length: 21 }, () => new Browser(srv));
    const backs: string[] = [];
    for (const b of browsers) backs.push(await b.start(p));
    let release = () => {};
    p.holdToken = new Promise((done) => (release = done));
    const running = browsers.slice(0, 20).map((b, i) => b.get(backs[i]));
    while (p.tokenRequestsHeld < 20) await Bun.sleep(5);
    expect((await browsers[20].get(backs[20])).status).toBe(429);
    release();
    p.holdToken = null;
    await Promise.all(running);
    expect(browsers.map((b) => b.user())).toEqual([
      ...Array<string>(20).fill("Anna"),
      null,
    ]);

    // An answer that goes on to the phone app counts too.
    const junk = (state = "b") =>
      new Browser(srv).get(`/auth/company/callback?code=a&state=${state}`);
    const statuses = new Set<number>();
    // This minute already has 23: the owner's test, Anna's Connect, these 21.
    for (let i = 0; i < 300 - 23; i++)
      statuses.add((await junk(i % 2 ? "b" : "app.b")).status);
    expect(statuses.has(429)).toBe(false);
    expect((await junk()).status).toBe(429);
    expect((await junk("app.b")).status).toBe(429);
    setSystemTime(new Date(Date.now() + MIN + 1000));
    expect((await junk()).status).not.toBe(429);
  }, 20_000);
});

// The app's web view has the cookies, and the person is at the provider in the phone's
// sign-in sheet, which is a browser with none of them.
describe("company sign-in: the phone app", () => {
  class PhoneApp extends Browser {
    override request(path: string, init: RequestInit = {}): Promise<Response> {
      const headers = new Headers(init.headers);
      headers.set(
        "User-Agent",
        "Mozilla/5.0 (Linux; Android 16) IsomuxApp/1.0",
      );
      return super.request(path, { ...init, headers });
    }
  }
  // What the app gets when a browser opens the provider's way back.
  async function answerFor(b: Browser, back: string, host = {}) {
    const res = await b.get(back, host);
    const [page, answer] = (res.headers.get("location") ?? "").split("#");
    return {
      status: res.status,
      page,
      answer: Object.fromEntries(new URLSearchParams(answer)),
      cookies: res.headers.getSetCookie(),
    };
  }
  // The app opens the answer in its web view.
  async function throughSheet(srv: TestServer, app: Browser, back: string) {
    const { answer } = await answerFor(new Browser(srv), back);
    expect(answer.office).toBe(ORIGIN);
    return app.get(`/auth/company/callback?${answer.answer}`);
  }

  it("signs in, connects and tests through the sheet", async () => {
    const { srv, owner, p } = await liveOffice();
    const anna = (await srv.seedMember("Anna")).rawSessionId;
    p.person = person("anna");
    const url = async (app: Browser, path: string) =>
      ((await (await app.post(path)).json()) as { url: string }).url;

    const connecting = new PhoneApp(srv, anna);
    const connectAt = await url(
      connecting,
      "/api/users/Anna/company-account/connect",
    );
    await throughSheet(srv, connecting, connecting.back(p, connectAt));
    const offer = await offered(srv, anna, "Anna");
    expect(await confirmOffer(srv, anna, "Anna", offer?.id)).toEqual([
      204,
      undefined,
    ]);

    const app = new PhoneApp(srv);
    const end = await throughSheet(srv, app, await app.start(p, "/agents"));
    expect(officePath(end.headers.get("location"))).toBe("/agents");
    expect(app.user()).toBe("Anna");

    const before = (await settings(srv, owner)).test?.at;
    setSystemTime(new Date(Date.now() + MIN));
    const testing = new PhoneApp(srv, owner.rawSessionId);
    const testAt = await url(testing, "/api/company-sign-in/test");
    await throughSheet(srv, testing, testing.back(p, testAt));
    const { test } = await settings(srv, owner);
    expect(test?.ok).toBe(true);
    expect(test?.at).not.toBe(before);
  });

  it("goes through the sheet again when Google must ask for consent", async () => {
    const p = newProvider(GOOGLE);
    const { srv, owner } = await liveOffice(p);
    await pendingMember(srv, owner, "Anna", ANNA);
    p.person = person("anna", { email_verified: true, hd: "acme.example" });
    p.faults = { refreshTokenOnlyWithConsent: true };
    const app = new PhoneApp(srv);
    const first = await throughSheet(srv, app, await app.start(p));
    const again = first.headers.get("location");
    expect(new URL(again!).searchParams.get("prompt")).toBe("consent");
    await throughSheet(srv, app, app.back(p, again));
    expect(app.user()).toBe("Anna");
  });

  // Anyone can write a link that begins as an answer for the app does.
  it("sends an answer on as it came, and leaves the browser's own sign-in alone", async () => {
    const { srv, p } = await withAnna();
    const b = new Browser(srv);
    const own = await b.start(p);
    for (const query of [
      "code=4%2F0Ab_c-d%2Be&state=app.x&iss=https%3A%2F%2Facme.okta.com",
      "error=access_denied&error_description=No%20%26%20never%3D%23+1&state=app.x",
    ])
      expect(
        await answerFor(b, `/auth/company/callback?${query}`, {
          Host: "evil.example",
          "X-Forwarded-Host": "evil.example",
        }),
      ).toEqual({
        status: 303,
        page: "https://isomux.com/app/signed-in",
        answer: { office: ORIGIN, answer: query },
        cookies: [],
      });
    expect(p.requests).toEqual([]);
    await b.get(own);
    expect(b.user()).toBe("Anna");
  });
});

describe("a member with a company account", () => {
  it("has no sign-in link, device link or email code, until it is disconnected", async () => {
    const { srv, owner, p } = await liveOffice();
    const anna = await confirmedMember(srv, owner, "Anna", ANNA);
    await setSwitch(srv, owner, true);
    // A link that somebody made before.
    const link = async (kind: "owner" | "self") => {
      const mint = await mintInvite({
        userId: anna.id,
        createdBy: null,
        kind,
        ttlMs: INVITE_TTL_MS,
        callerSessionIdHash: null,
      });
      return mint.ok ? mint.rawToken : null;
    };
    const old = [await link("owner"), await link("self")];
    p.person = person("anna");
    await connect(srv, anna.session, "Anna", p);

    const opens = async (token: string | null) => {
      if (!token) return false;
      const b = new Browser(srv);
      b.keep(await acceptForm(srv, token));
      return b.user() === "Anna";
    };
    const mails = async () => {
      const before = mailsTo(ANNA, "signIn").length;
      await wallAndWait(srv, ANNA);
      return mailsTo(ANNA, "signIn").length - before;
    };
    for (const token of [...old, await link("owner"), await link("self")])
      expect(await opens(token)).toBe(false);
    expect(await mails()).toBe(0);
    const own = await api(srv, "/api/invites/self", {
      method: "POST",
      session: anna.session,
    });
    expect([own.status, code(own)]).toEqual([409, "company_account_only"]);
    // The session that connected it goes on.
    expect((await account(srv, anna.session, "Anna")).connected).toBe(true);

    const gone = await api(srv, "/api/users/Anna/company-account", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(gone.status).toBe(204);
    // The links from before the Connect are gone for good.
    for (const token of old) expect(await opens(token)).toBe(false);
    expect(await opens(await link("owner"))).toBe(true);
    // One mail a minute for an address, and the wall was asked just now.
    _testSetEmailLinkClock(() => Date.now() + 2 * MIN);
    expect(await mails()).toBe(1);
  });

  it("loses the links from before a sign-in, but never one of the admin socket", async () => {
    const { srv, owner, p } = await liveOffice();
    const userId = await pendingMember(srv, owner, "Anna", ANNA);
    const link = async (kind: "owner" | "self", createdBy: string) => {
      const mint = await mintInvite({
        userId,
        createdBy,
        kind,
        ttlMs: INVITE_TTL_MS,
        callerSessionIdHash: null,
      });
      if (!mint.ok) throw new Error(mint.error);
      return mint.rawToken;
    };
    const old = await link("self", "Morgan");
    const admin = await link("owner", ADMIN_CLI_CREATED_BY);
    p.person = person("anna");
    const b = new Browser(srv);
    await b.signIn(p);
    expect(b.user()).toBe("Anna");
    const opens = async (token: string) => {
      const other = new Browser(srv);
      other.keep(await acceptForm(srv, token));
      return other.user();
    };
    expect(await opens(old)).toBeNull();
    expect(await opens(admin)).toBe("Anna");
    await api(srv, "/api/users/Anna/company-account", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(await opens(old)).toBeNull();
  });

  it("confirms a new address in their own browser, and the link signs nobody in", async () => {
    const { srv, owner, p } = await withAnna();
    const address = "anna.new@acme.example";
    const put = await setEmail(srv, owner, "Anna", address);
    expect([put.status, put.body.mailed]).toEqual([200, "confirm"]);
    const token = tokenOf(mailsTo(address, "confirm")[0]);
    const confirmed = async () => {
      const r = await api(srv, "/api/users/Anna/email", {
        session: owner.rawSessionId,
      });
      return r.body.confirmed;
    };
    const hasButton = async (b: Browser) =>
      (await (await b.get(`/i/${token}`)).text()).includes("/auth/accept");

    // On a phone: signed out the link opens nothing, and offers nothing.
    const phone = new Browser(srv);
    expect(await hasButton(phone)).toBe(false);
    phone.keep(await acceptForm(srv, token));
    expect(phone.user()).toBeNull();
    expect(await confirmed()).toBe(false);

    // In another member's browser neither.
    const other = new Browser(srv, owner.rawSessionId);
    const conflict = await other.get(`/i/${token}`);
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).not.toContain("/auth/accept");

    // Once Anna signed in there, it confirms.
    await phone.signIn(p);
    expect(phone.user()).toBe("Anna");
    expect(await hasButton(phone)).toBe(true);
    await acceptForm(srv, token, phone.cookies.get(sessionCookieName()));
    expect(await confirmed()).toBe(true);
  });

  it("is not opened by the account any more after a disconnect or a removal", async () => {
    const { srv, owner, p } = await withAnna();
    const id = idOf("Anna");
    const signIn = async () => {
      const b = new Browser(srv);
      const res = await b.signIn(p);
      expect(res.status).toBeLessThan(500);
      return b.user();
    };
    expect(await signIn()).toBe("Anna");
    const remove = (path: string) =>
      api(srv, path, { method: "DELETE", session: owner.rawSessionId });
    expect((await remove("/api/users/Anna/company-account")).status).toBe(204);
    // Also with nothing to disconnect.
    expect((await remove("/api/users/Anna/company-account")).status).toBe(204);
    expect(await signIn()).toBeNull();

    // Disconnected, then removed: the account stays known, and makes nobody.
    expect((await remove("/api/users/Anna")).status).toBeLessThan(300);
    expect(await signIn()).toBeNull();
    expect(listUsers().some((u) => u.id === id)).toBe(false);
  });

  // The tokens still work at the provider.
  it("leaves no refresh token behind after a disconnect, an admin revoke or a removal", async () => {
    const ways: Record<
      string,
      (s: Awaited<ReturnType<typeof withAnna>>) => Promise<{ status: number }>
    > = {
      disconnect: ({ srv, owner }) =>
        api(srv, "/api/users/Anna/company-account", {
          method: "DELETE",
          session: owner.rawSessionId,
        }),
      revoke: async () => {
        const res = await handleRevoke({ name: "Anna" }, undefined);
        expect(await res.json()).toMatchObject({ companyAccount: true });
        return res;
      },
      removal: ({ srv, owner }) =>
        api(srv, "/api/users/Anna", {
          method: "DELETE",
          session: owner.rawSessionId,
        }),
    };
    for (const [way, end] of Object.entries(ways)) {
      const s = await withAnna();
      const [token] = s.p.liveRefreshTokens().slice(-1);
      const kept = () => storedFiles(s.srv).some((f) => f.text.includes(token));
      expect([way, kept()]).toEqual([way, true]);
      expect((await end(s)).status).toBeLessThan(300);
      expect([way, kept()]).toEqual([way, false]);
      const b = new Browser(s.srv);
      await b.signIn(s.p);
      expect([way, b.user()]).toEqual([way, null]);
      await resetCompanyFixture();
    }
  });
});

describe("what company sign-in stores", () => {
  it("keeps each secret in a private file of its own, and gives none out", async () => {
    const { srv, owner, p, anna } = await withAnna();
    const files = storedFiles(srv);
    expect(files.map((f) => [f.path, f.mode])).toEqual(
      files.map((f) => [f.path, 0o600]),
    );
    const holding = (text: string) =>
      files.filter((f) => f.text.includes(text)).map((f) => f.path);
    const tokens = p.liveRefreshTokens().flatMap(holding);
    expect(tokens).toEqual(["company-sign-in/refresh-tokens.json"]);
    expect(holding(SECRET)).toEqual(["company-sign-in/client-secret"]);

    const wire = JSON.stringify([
      await settings(srv, owner),
      await account(srv, anna, "Anna"),
      (await api(srv, "/api/users", { session: owner.rawSessionId })).body,
    ]);
    for (const secret of [SECRET, ...p.liveRefreshTokens()])
      expect(wire).not.toContain(secret);
  });

  it("leaves the secret and the refresh tokens out of a backup, and moves them with the office", () => {
    const root = "home/u/.isomux";
    const unit = BACKUP_EXCLUSIONS.find((e) =>
      e.archivePatterns(root).includes(`${root}/company-sign-in/client-secret`),
    );
    expect(unit?.archivePatterns(root)).toContain(
      `${root}/company-sign-in/refresh-tokens.json`,
    );
    expect(MOVE_CARRIED_UNITS as readonly string[]).toContain(unit!.id);
    // Who is connected, and who was removed, comes back with a backup.
    const all = BACKUP_EXCLUSIONS.flatMap((e) => e.archivePatterns(root));
    for (const kept of ["", "/", "/*", "/links.json", "/settings.json"])
      expect(all).not.toContain(`${root}/company-sign-in${kept}`);
  });

  it("signs nobody in whose account it could not save", async () => {
    const { srv, owner, p } = await liveOffice();
    await pendingMember(srv, owner, "Anna", ANNA);
    p.person = person("anna");
    const dir = join(srv.stateRoot, "company-sign-in");
    const b = new Browser(srv);
    const refused = async () => {
      await b.get(await b.start(p));
      expect(b.user()).toBeNull();
      expect((await account(srv, owner.rawSessionId, "Anna")).connected).toBe(
        false,
      );
    };
    chmodSync(dir, 0o500);
    try {
      await refused();
    } finally {
      chmodSync(dir, 0o700);
    }
    // Only the refresh token cannot be saved: no account without its token.
    const inTheWay = join(dir, "refresh-tokens.json.tmp");
    mkdirSync(inTheWay);
    await refused();
    rmdirSync(inTheWay);
    await b.signIn(p);
    expect(b.user()).toBe("Anna");
  });

  it.each([
    ["links.json", "damaged"],
    ["links.json", "gone"],
    ["links.json", "of another shape"],
    ["settings.json", "damaged"],
  ])(
    "lets nobody in while %s is %s, and overwrites nothing",
    async (name, how) => {
      const { srv: before, owner, p, anna } = await withAnna();
      // Links from before the damage: Bo's own, and one of the admin socket.
      await before.seedMember("Bo");
      const link = async (kind: "owner" | "self", createdBy: string) => {
        const mint = await mintInvite({
          userId: idOf("Bo"),
          createdBy,
          kind,
          ttlMs: INVITE_TTL_MS,
          callerSessionIdHash: null,
        });
        if (!mint.ok) throw new Error(mint.error);
        return mint.rawToken;
      };
      const own = await link("self", "Bo");
      const admin = await link("owner", ADMIN_CLI_CREATED_BY);
      const session = await adminSession(before, "Morgan");
      const file = join(before.stateRoot, "company-sign-in", name);
      const good = readFileSync(file, "utf8");
      if (how === "gone") rmSync(file);
      else if (how === "of another shape")
        writeFileSync(file, good.replaceAll('"refused"', '"paused"'));
      else writeFileSync(file, good.slice(0, -10));
      const now = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
      const harmed = now();
      // The start and each visit read the file again, and only the first one is
      // in the log.
      const log = spyOn(console, "error").mockImplementation(() => {});
      let srv: TestServer;
      try {
        srv = await before.restart();
        for (let i = 0; i < 3; i++) await new Browser(srv).get("/auth/company");
        const lines = log.mock.calls.filter(([line]) =>
          String(line).includes(name),
        );
        expect(lines).toHaveLength(1);
      } finally {
        log.mockRestore();
      }
      const b = new Browser(srv);
      const res = await b.get("/auth/company");
      const at = res.headers.get("location");
      if (at) await b.get(b.back(p, at));
      expect(b.user()).toBeNull();
      // Only a session that began at the admin socket works, an owner's too.
      const sessions = [anna, owner.rawSessionId];
      expect(sessions.map(signedIn)).toEqual([null, null]);
      const read = await api(srv, "/api/users/Anna/company-account", {
        session,
      });
      expect([read.status, code(read)]).toEqual([503, "records_unreadable"]);
      const drop = await api(srv, "/api/users/Anna/company-account", {
        method: "DELETE",
        session,
      });
      expect([drop.status, code(drop)]).toEqual([503, "records_unreadable"]);
      // Nobody's link works now, but the admin socket's: it is the way back.
      const opens = async (token: string) => {
        const other = new Browser(srv);
        other.keep(await acceptForm(srv, token));
        return other.user();
      };
      expect(await opens(own)).toBeNull();
      expect(await opens(admin)).toBe("Bo");
      // The owner has no company account to blame.
      const minted = await api(srv, "/api/invites/self", {
        method: "POST",
        session,
      });
      expect([minted.status, code(minted)]).toEqual([
        503,
        "records_unreadable",
      ]);
      expect(now()).toBe(harmed);

      // Put back while the office runs, all works again.
      writeFileSync(file, good);
      expect(sessions.map(signedIn)).toEqual(["Anna", "Morgan"]);
      const again = new Browser(await srv.restart());
      await again.signIn(p);
      expect(again.user()).toBe("Anna");
    },
  );
});
