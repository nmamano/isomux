// The sign-in wall's email field, end to end over HTTP (task 3be8a01f, part 3).
//
// What this freezes:
//   - the office switch turns on only with mail, a configured Public URL and
//     the caller's own confirmed address, saves nothing when refused, and is
//     live only while those still hold;
//   - POST /auth/email-link answers the same bytes for a member's address, an
//     unknown one, a refused input, a limit hit, the switch off and a
//     signed-in browser (a 303 to the code page, task f483767d), never echoes
//     the address, and sets no cookie but a new pending one;
//   - nothing that depends on a match runs before the answer is returned;
//   - the wall matches a confirmed address, and an unconfirmed one only of a
//     member who never signed in; the mail carries no link (task c87cb819);
//     the code works once for 15 minutes, signs in the browser that asked,
//     and when the confirm cannot be saved the member is still signed in and
//     stays matchable;
//   - a new wall row replaces only the member's earlier wall row; a changed
//     or moved address kills it;
//   - the per-client limit applies on the box and per forwarded client behind
//     a declared proxy, and is skipped behind an undeclared one;
//   - the office day cap counts sent mails only and pages once;
//   - the wall's button wears the sign-in page's look (task 68588658).
//
// Seam: startTestServer() with a configured Public URL, the mail transport
// replaced by a capture, the limits clock injected. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { chmodSync } from "fs";
import type { TestServer } from "./harness.ts";
import {
  emailCodeCookieName,
  listActiveSessionsForUserId,
  mintInvite,
  sessionCookieName,
  INVITE_TTL_MS,
  SELF_INVITE_TTL_MS,
} from "../auth.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import {
  getMemberEmail,
  setMemberEmail,
  MAIL_DIR,
} from "../mail/member-emails.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import {
  _testEmailSignInIdle,
  _testHoldEmailSignInQueue,
} from "../mail/email-sign-in-queue.ts";
import {
  EMAIL_LINK_TTL_MS,
  matchableMemberCount,
  runEmailSignInJob,
  setOnEmailSignInCap,
} from "../mail/email-sign-in.ts";
import { officeDayCap } from "../mail/email-sign-in-limits.ts";
import { getUserByName } from "../users.ts";
import {
  sent,
  MIN,
  resetEmailFixture,
  capture,
  api,
  code,
  setEmail,
  setSwitch,
  readSwitch,
  tokenOf,
  mailsTo,
  isLive,
  acceptForm,
  postWall,
  wallAndWait,
  wallPage,
  hasEmailForm,
  office,
  confirmedMember,
  pendingMember,
  emailRowsOf,
  pendingOf,
  postCode,
  wallRowLive,
  wallTokenOf,
} from "./email-sign-in-fixture.ts";

afterEach(resetEmailFixture);

// A pending-cookie hash for the job's direct calls (task f483767d).
const PENDING = "a".repeat(64);

const styleOf = (html: string) => html.match(/<style>[\s\S]*?<\/style>/)?.[0];

// The answer signed a browser in: it sets a session cookie.
const signsIn = (res: Response) =>
  res.headers
    .getSetCookie()
    .some((c) => c.startsWith(`${sessionCookieName()}=`) && !/=;/.test(c));

// Ask on the wall for `email` and wait for the job; the browser's pending
// cookie and the code of the newest sign-in mail to `email`.
async function askCode(
  srv: TestServer,
  email: string,
  opts: { headers?: Record<string, string> } = {},
): Promise<{ pending: string; token: string; code: string }> {
  const res = await wallAndWait(srv, email, opts);
  const mails = mailsTo(email, "signIn");
  expect(mails.length).toBeGreaterThan(0);
  const token = wallTokenOf(mails[mails.length - 1]);
  return { pending: pendingOf(res), token, code: emailCodeOf(token) };
}

describe("email sign-in: the office switch", () => {
  it("turns on only with mail, a Public URL and the caller's confirmed address; a refusal saves nothing", async () => {
    // No mail, no own address.
    const { srv, owner } = await office({ switchOn: false, mail: false });
    const off = await readSwitch(srv, owner);
    expect(off.body).toMatchObject({ enabled: false, live: false });
    expect(off.body.blockers).toEqual(
      expect.arrayContaining(["mail_not_set_up", "own_email_unconfirmed"]),
    );
    const r1 = await setSwitch(srv, owner, true);
    expect([r1.status, code(r1)]).toEqual([409, "mail_not_set_up"]);
    expect((await readSwitch(srv, owner)).body.enabled).toBe(false);

    // Mail now, still no confirmed own address.
    await api(srv, "/api/mail-settings", {
      method: "PUT",
      session: owner.rawSessionId,
      body: {
        host: "127.0.0.1",
        port: 2525,
        tls: "none",
        user: "office@example.com",
        password: "x",
        from: "office@example.com",
      },
    });
    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    const r2 = await setSwitch(srv, owner, true);
    expect([r2.status, code(r2)]).toEqual([409, "own_email_unconfirmed"]);
    expect((await readSwitch(srv, owner)).body.enabled).toBe(false);

    // Confirmed: it turns on.
    await acceptForm(
      srv,
      tokenOf(mailsTo("morgan@example.com", "confirm")[0]),
      owner.rawSessionId,
    );
    const on = await setSwitch(srv, owner, true);
    expect(on.status).toBe(200);
    expect((await readSwitch(srv, owner)).body).toMatchObject({
      enabled: true,
      live: true,
      blockers: [],
    });
  });

  it("without a configured Public URL it cannot turn on", async () => {
    const { srv, owner } = await office({ switchOn: false, publicUrl: false });
    const r = await setSwitch(srv, owner, true);
    expect([r.status, code(r)]).toEqual([409, "public_url_needed"]);
    expect((await readSwitch(srv, owner)).body.enabled).toBe(false);
  });

  it("a save with no boolean switch is refused and leaves the switch as it is", async () => {
    const { srv, owner } = await office();
    for (const body of [{}, { notifyUnknown: false }, { enabled: "false" }]) {
      const r = await api(srv, "/api/email-sign-in", {
        method: "PUT",
        session: owner.rawSessionId,
        body,
      });
      expect([body, r.status, code(r)]).toEqual([body, 422, "invalid_request"]);
      expect((await readSwitch(srv, owner)).body.enabled).toBe(true);
    }
  });

  it("a member cannot turn it on", async () => {
    const { srv } = await office({ switchOn: false });
    const ana = await srv.seedMember("Ana");
    const r = await api(srv, "/api/email-sign-in", {
      method: "PUT",
      session: ana.rawSessionId,
      body: { enabled: true },
    });
    expect(r.status).toBe(403);
  });

  it("the wall shows the field only while live; with mail gone it hides and sends nothing, and turning off always works", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const wall = await wallPage(srv);
    expect(hasEmailForm(wall)).toBe(true);
    // Its button wears the pre-auth primary button look.
    const form = wall.match(
      /<form[^>]*action="\/auth\/email-link"[\s\S]*?<\/form>/,
    )![0];
    expect(form).toMatch(/<button type="submit" class="primary">/);
    // Outside the dark-scheme overrides: the light look is the base rule.
    const baseCss = styleOf(wall)!.replace(
      /@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g,
      "",
    );
    expect(baseCss).toMatch(/\.primary\b[^{}]*\{[^}]*background:/);

    await api(srv, "/api/mail-settings", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect((await readSwitch(srv, owner)).body).toMatchObject({
      enabled: true,
      live: false,
    });
    expect(hasEmailForm(await wallPage(srv))).toBe(false);
    capture();
    await wallAndWait(srv, "pia@example.com");
    expect(sent).toEqual([]);
    expect(emailRowsOf("Pia")).toEqual([]);

    const r = await setSwitch(srv, owner, false);
    expect(r.status).toBe(200);
    expect((await readSwitch(srv, owner)).body.enabled).toBe(false);
  });

  it("a request admitted while live sends nothing when the switch turns off before its job runs", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const release = _testHoldEmailSignInQueue();
    try {
      const res = await postWall(srv, "pia@example.com");
      await res.text();
      expect((await setSwitch(srv, owner, false)).status).toBe(200);
    } finally {
      release();
    }
    await _testEmailSignInIdle();
    expect(sent).toEqual([]);
    expect(emailRowsOf("Pia")).toEqual([]);
  });

  it("a fresh office shows no field", async () => {
    const { srv } = await office({ switchOn: false });
    expect(hasEmailForm(await wallPage(srv))).toBe(false);
  });
});

describe("email sign-in: a job across a server stop", () => {
  it("a job that outlives the server's stop mints and mails nothing once stillCurrent is false", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    // Stopped before the job started: no link, no mail.
    await runEmailSignInJob("pia@example.com", "Acme", PENDING, () => false);
    expect(emailRowsOf("Pia")).toEqual([]);
    expect(sent).toEqual([]);
    // Stopped while the mint ran: the row may exist, but no mail goes out.
    await runEmailSignInJob(
      "pia@example.com",
      "Acme",
      PENDING,
      () => emailRowsOf("Pia").length === 0,
    );
    expect(emailRowsOf("Pia").length).toBe(1);
    expect(sent).toEqual([]);
    // The same job while current mails the link (the case is live).
    _testSetEmailLinkClock(() => Date.now() + 2 * MIN);
    await runEmailSignInJob("pia@example.com", "Acme", PENDING, () => true);
    expect(mailsTo("pia@example.com", "signIn").length).toBe(1);
  });
});

describe("email sign-in: the answer", () => {
  it("is the same bytes for a member, an unknown address, a bad input, a limit hit, the switch off and a signed-in browser", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");

    // The pending cookie's value is new on every answer (task f483767d);
    // everything else, its attributes included, is the same bytes.
    const pendingName = emailCodeCookieName();
    const pendingValues: string[] = [];
    type Answer = { status: number; headers: string[]; body: string };
    const answer = async (res: Response): Promise<Answer> => ({
      status: res.status,
      headers: [...res.headers.entries()]
        .filter(([k]) => k !== "date" && k !== "content-length")
        .map(([k, v]) => {
          if (k !== "set-cookie" || !v.startsWith(`${pendingName}=`))
            return `${k}: ${v}`;
          const value = v.split(";")[0].slice(pendingName.length + 1);
          pendingValues.push(value);
          return `${k}: ${v.replace(value, "<pending>")}`;
        })
        .sort(),
      body: await res.text(),
    });

    const cases: [string, Answer][] = [];
    cases.push([
      "member",
      await answer(await postWall(srv, "pia@example.com")),
    ]);
    cases.push([
      "unknown",
      await answer(await postWall(srv, "nobody@example.com")),
    ]);
    cases.push([
      "bad input",
      await answer(await postWall(srv, "not an address")),
    ]);
    // The same address again inside its minute: over the limit.
    cases.push(["limit", await answer(await postWall(srv, "pia@example.com"))]);
    cases.push([
      "signed in",
      await answer(
        await postWall(srv, "zed@example.com", { session: pia.session }),
      ),
    ]);
    // The member's job reads the switch when it starts, after its answer: let
    // it mail before the switch goes off.
    await _testEmailSignInIdle();
    await setSwitch(srv, owner, false);
    // Past the address's minute, so the switch refuses this one, not the limit.
    _testSetEmailLinkClock(() => Date.now() + 2 * MIN);
    cases.push([
      "switch off",
      await answer(await postWall(srv, "pia@example.com")),
    ]);

    const first = cases[0][1];
    // PRG: a 303 to the code page, so a reload there mails nothing again.
    expect(first.status).toBe(303);
    expect(first.headers).toContain("location: /auth/email-code");
    // The only cookie is the pending one, with a new value every time.
    expect(first.headers.filter((h) => h.startsWith("set-cookie"))).toEqual([
      expect.stringMatching(
        new RegExp(`^set-cookie: ${pendingName}=<pending>;`),
      ),
    ]);
    expect(new Set(pendingValues).size).toBe(cases.length);
    for (const [name, a] of cases) {
      expect({ name, a }).toEqual({ name, a: first });
      expect(a.body).not.toContain("example.com");
      expect(a.body).not.toContain("not an address");
    }
    await _testEmailSignInIdle();
    // Only the first request mailed.
    expect(sent.map((m) => `${m.kind} ${m.to}`)).toEqual([
      "signIn pia@example.com",
    ]);
  });

  it("is returned before any lookup, mint or mail", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const release = _testHoldEmailSignInQueue();
    try {
      const res = await postWall(srv, "pia@example.com");
      expect(res.status).toBe(303);
      await res.text();
      // Answered, and still nothing minted or mailed.
      expect(emailRowsOf("Pia")).toEqual([]);
      expect(sent).toEqual([]);
    } finally {
      release();
    }
    await _testEmailSignInIdle();
    expect(emailRowsOf("Pia").length).toBe(1);
    expect(mailsTo("pia@example.com", "signIn").length).toBe(1);
  });
});

describe("email sign-in: the code", () => {
  it("the mail has no link, the row lasts 15 minutes, and the code signs in the asking browser once, as an email session", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending, token, code } = await askCode(srv, "pia@example.com", {
      headers: { "X-Forwarded-Host": "evil.example", Host: "evil.example" },
    });
    const mail = mailsTo("pia@example.com", "signIn")[0];
    expect(mail.text).not.toContain("evil.example");
    expect(mail.text).not.toMatch(/https?:\/\//);

    const row = emailRowsOf("Pia")[0];
    expect(row.expiresAt - row.createdAt).toBe(EMAIL_LINK_TTL_MS);
    expect(EMAIL_LINK_TTL_MS).toBe(15 * MIN);
    expect(row.extendable).toBeUndefined();

    const before = listActiveSessionsForUserId(pia.id).length;
    const res = await postCode(srv, code, pending);
    expect(res.status).toBe(302);
    expect(signsIn(res)).toBe(true);
    const sessions = listActiveSessionsForUserId(pia.id);
    expect(sessions.length).toBe(before + 1);
    expect(sessions.some((s) => s.source === "email")).toBe(true);
    expect(wallRowLive(token)).toBe(false);
    expect(signsIn(await postCode(srv, code, pending))).toBe(false);
  });

  it("a new wall row replaces the member's earlier one and leaves their New device and owner links", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const self = await mintInvite({
      userId: pia.id,
      kind: "self",
      createdBy: "Pia",
      ttlMs: SELF_INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    const ownerLink = await mintInvite({
      userId: pia.id,
      kind: "owner",
      createdBy: "Morgan",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!self.ok || !ownerLink.ok) throw new Error("mint");

    const first = await askCode(srv, "pia@example.com");
    _testSetEmailLinkClock(() => Date.now() + 2 * MIN);
    const second = await askCode(srv, "pia@example.com");
    expect(mailsTo("pia@example.com", "signIn").length).toBe(2);

    expect(wallRowLive(first.token)).toBe(false);
    expect(wallRowLive(second.token)).toBe(true);
    expect(isLive(self.rawToken)).toBe(true);
    expect(isLive(ownerLink.rawToken)).toBe(true);
  });

  it("an owner signs in by email too", async () => {
    const { srv } = await office();
    const { pending, code } = await askCode(srv, "morgan@example.com");
    expect(signsIn(await postCode(srv, code, pending))).toBe(true);
  });
});

describe("email sign-in: which addresses match", () => {
  it("an unconfirmed address of a member who signed in before never matches", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    await setEmail(srv, owner, "Pia", "pia@example.com"); // confirm not clicked
    sent.length = 0;
    await wallAndWait(srv, "pia@example.com");
    expect(sent).toEqual([]);
    expect(emailRowsOf("Pia")).toEqual([]);
  });

  it("when the confirm cannot be saved, the member is signed in and stays matchable", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", "neo@example.com");
    const { pending, code } = await askCode(srv, "neo@example.com");
    chmodSync(MAIL_DIR, 0o500); // the confirm write fails
    let res: Response;
    try {
      res = await postCode(srv, code, pending);
    } finally {
      chmodSync(MAIL_DIR, 0o700);
    }
    expect(signsIn(res)).toBe(true);
    expect(getMemberEmail(id)?.confirmedAt).toBeNull();
    expect(getUserByName("Neo")?.pendingSignIn).toBe(true);
    // Still matchable: a new wall request mails a new link.
    _testSetEmailLinkClock(() => Date.now() + 2 * MIN);
    await wallAndWait(srv, "neo@example.com");
    expect(mailsTo("neo@example.com", "signIn").length).toBe(2);
  });

  it("a code for an address the member no longer holds signs nobody in", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", "neo@example.com");
    const { pending, code } = await askCode(srv, "neo@example.com");
    // The store moved under the live row (no route revoked it).
    expect(setMemberEmail(id, "neo@other.example").ok).toBe(true);
    expect(signsIn(await postCode(srv, code, pending))).toBe(false);
    expect(getUserByName("Neo")?.pendingSignIn).toBe(true);
  });

  it("an owner's change of the address removes the wall row from the list and kills its code", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    const { pending, code } = await askCode(srv, "neo@example.com");
    expect(emailRowsOf("Neo").length).toBe(1);
    const r = await setEmail(srv, owner, "Neo", "neo2@example.com");
    expect(r.status).toBe(200);
    expect(emailRowsOf("Neo")).toEqual([]);
    expect(signsIn(await postCode(srv, code, pending))).toBe(false);
  });
});

describe("email sign-in: the per-client limit over HTTP", () => {
  // 10 requests an hour per client: 10 bad inputs, then a member's address.
  async function exhaust(srv: TestServer, headers: Record<string, string>) {
    for (let i = 0; i < 10; i++) {
      const r = await postWall(srv, "bad", { headers });
      await r.text();
    }
  }

  it("applies on the box", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    await exhaust(srv, {});
    await wallAndWait(srv, "pia@example.com");
    expect(sent).toEqual([]);
  });

  it("is skipped behind an undeclared proxy: every visitor shares one address", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const fwd = { "X-Forwarded-For": "198.51.100.7" };
    await exhaust(srv, fwd);
    await wallAndWait(srv, "pia@example.com", { headers: fwd });
    expect(mailsTo("pia@example.com", "signIn").length).toBe(1);
  });

  it("counts each forwarded client on its own behind a declared same-host proxy", async () => {
    const { srv, owner } = await office({ trustedProxy: "same-host" });
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    await confirmedMember(srv, owner, "Ana", "ana@example.com");
    const a = { "X-Forwarded-For": "198.51.100.7" };
    const b = { "X-Forwarded-For": "198.51.100.8" };
    await exhaust(srv, a);
    await wallAndWait(srv, "pia@example.com", { headers: a });
    expect(sent).toEqual([]);
    await wallAndWait(srv, "ana@example.com", { headers: b });
    expect(mailsTo("ana@example.com", "signIn").length).toBe(1);
  });
});

describe("email sign-in: the office day cap", () => {
  it("counts sent mails only, and pages the owners once", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const pages: number[] = [];
    setOnEmailSignInCap((cap) => pages.push(cap));
    const cap = officeDayCap(matchableMemberCount());
    expect(matchableMemberCount()).toBe(2); // Morgan and Pia

    // Unknown addresses send nothing and take nothing from the cap.
    for (let i = 0; i < 60; i++)
      await runEmailSignInJob(
        `nobody${i}@example.com`,
        "Acme",
        PENDING,
        () => true,
      );
    expect(sent).toEqual([]);

    for (let i = 0; i < cap; i++)
      await runEmailSignInJob("pia@example.com", "Acme", PENDING, () => true);
    expect(mailsTo("pia@example.com", "signIn").length).toBe(cap);
    await runEmailSignInJob("pia@example.com", "Acme", PENDING, () => true);
    await runEmailSignInJob("pia@example.com", "Acme", PENDING, () => true);
    expect(mailsTo("pia@example.com", "signIn").length).toBe(cap);
    expect(pages).toEqual([cap]);
    void pia;
  });
});
