// The email code (task f483767d): a person who asks for a sign-in mail on the
// wall can type the code from the mail in the same browser, so an iPhone Home
// Screen app (its own cookie jar, no way to open a link) can sign in.
//
// What this freezes:
//   - POST /auth/email-link answers 303 to the code page and sets a pending
//     cookie; the mail carries the code (derived from the link token) in its
//     subject and alone on its first line, then the link, in every language;
//   - POST /auth/email-code with the pending cookie of the browser that asked
//     and the code signs that browser in once, as an email session, clears
//     the pending cookie and spends the link with it; the link spends the
//     code too;
//   - every refusal (wrong code, no cookie, a cookie no row holds, a stranger
//     who asked, a replaced, expired or spent row, an address taken away, a
//     member removed, input with no code) is one answer, and none writes to
//     disk;
//   - 5 wrong tries kill the code and leave the link working; a restart ends
//     a pending code (the binding is in memory only) and leaves the link;
//   - a browser signed in as another member: a wrong code gets the same
//     refusal (it never names the member); the right code gets the conflict
//     page and the session stays;
//   - the code page is the same with and without the cookie and mails
//     nothing; GET /i/ in another browser shows the code, in the browser that
//     asked it does not;
//   - a spent or expired link in a signed-out browser: the sign-in card, the
//     Home Screen line first on an iPhone, the wall's email form while email
//     sign-in is live;
//   - the wall: "I have a code" only while the pending cookie is there and
//     email sign-in is live; the Home Screen line when email sign-in is off.
//
// Markup the tests read (the worker's contract): data-email-code on the
// element that holds the code on /i/, data-home-screen-hint on the iPhone
// line of a spent or expired link, data-standalone-hint on the wall's line
// for a Home Screen app with no email sign-in, a link to /auth/email-code for
// "I have a code".
//
// Seam: startTestServer() through email-sign-in-fixture.ts (SMTP capture,
// limits clock). Zero LLM.

import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { readFileSync, statSync } from "fs";
import { join } from "path";
import type { TestServer } from "./harness.ts";
import {
  emailCodeCookieName,
  listActiveSessionsForUserId,
  peekInvite,
  sessionCookieName,
  validateSession,
} from "../auth.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import { _testEmailSignInIdle } from "../mail/email-sign-in-queue.ts";
import { EMAIL_LINK_TTL_MS } from "../mail/email-sign-in.ts";
import { sendMail, type OutgoingMail } from "../mail/mail-send.ts";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import { IOS_UA } from "../../ui/test-support/ios-browsers.ts";
import { mintMemberLink, mintExpiredLink } from "./member-link.ts";
import {
  MIN,
  acceptForm,
  api,
  confirmedMember,
  fx,
  hasEmailForm,
  isLive,
  mailsTo,
  office,
  pendingMember,
  resetEmailFixture,
  sent,
  setSwitch,
  tokenOf,
} from "./email-sign-in-fixture.ts";

afterEach(resetEmailFixture);

const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Each request to the wall moves the limits clock an hour on, so the
// per-address and per-client limits never refuse a case's next request.
let clockOffset = 0;
function nextHour() {
  clockOffset += 61 * MIN;
  const offset = clockOffset;
  _testSetEmailLinkClock(() => Date.now() + offset);
}
afterEach(() => {
  clockOffset = 0;
});

function cookieHeader(c: {
  pending?: string | null;
  session?: string;
}): Record<string, string> {
  const parts: string[] = [];
  if (c.session) parts.push(`${sessionCookieName()}=${c.session}`);
  if (c.pending) parts.push(`${emailCodeCookieName()}=${c.pending}`);
  return parts.length ? { Cookie: parts.join("; ") } : {};
}

// The value a response sets for `name`, or null when it sets none.
function setCookieValue(res: Response, name: string): string | null {
  const line = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  return line === undefined ? null : line.split(";")[0].slice(name.length + 1);
}

function setCookieLine(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

// POST /auth/email-link as the wall's form does; returns the pending cookie
// the answer set, after the deferred job ran.
async function ask(
  srv: TestServer,
  email: string,
  c: { session?: string; ua?: string } = {},
): Promise<{ res: Response; pending: string }> {
  nextHour();
  const res = await srv.http("/auth/email-link", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(c.ua ? { "User-Agent": c.ua } : {}),
      ...cookieHeader({ session: c.session }),
    },
    body: new URLSearchParams({ email }).toString(),
    redirect: "manual",
  });
  await res.arrayBuffer();
  await _testEmailSignInIdle();
  const pending = setCookieValue(res, emailCodeCookieName());
  expect(pending).toBeTruthy();
  return { res, pending: pending! };
}

function submit(
  srv: TestServer,
  code: string,
  c: { pending?: string | null; session?: string; origin?: string } = {},
) {
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...cookieHeader(c),
    },
    body: new URLSearchParams({ code }).toString(),
    redirect: "manual" as const,
  };
  // srv.http() sets the office's Origin itself: another origin needs a plain
  // fetch.
  if (c.origin)
    return fetch(`${srv.baseUrl}/auth/email-code`, {
      ...init,
      headers: { ...init.headers, Origin: c.origin, Connection: "close" },
    });
  return srv.http("/auth/email-code", init);
}

// The newest sign-in mail to `to`, its token and its code.
function lastMail(to: string): {
  mail: OutgoingMail;
  token: string;
  code: string;
} {
  const mails = mailsTo(to, "signIn");
  expect(mails.length).toBeGreaterThan(0);
  const mail = mails[mails.length - 1];
  const token = tokenOf(mail);
  return { mail, token, code: emailCodeOf(token) };
}

const wrongOf = (code: string) =>
  code.slice(0, 9) + String((Number(code[9]) + 1) % 10);

function sessionUser(res: Response): string | null {
  const raw = setCookieValue(res, sessionCookieName());
  return raw ? (validateSession(raw)?.username ?? null) : null;
}

// What a person sees of a mail: the subject holds the code as one run, and
// the first line of the body is the code alone.
function expectCodeInMail(
  mail: { subject: string; text: string },
  code: string,
) {
  expect(mail.subject).toContain(code);
  expect(
    mail.text
      .split("\n")
      .find((l) => l.trim() !== "")
      ?.trim(),
  ).toBe(code);
}

type Answer = { status: number; cookies: string[]; body: string };
async function answer(res: Response): Promise<Answer> {
  return {
    status: res.status,
    cookies: res.headers.getSetCookie(),
    body: await res.text(),
  };
}

describe("the wall's request", () => {
  it("answers 303 to the code page with a fresh pending cookie, and the mail carries the code", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const a = await ask(srv, "pia@example.com");
    expect(a.res.status).toBe(303);
    expect(a.res.headers.get("location")).toBe("/auth/email-code");
    const line = setCookieLine(a.res, emailCodeCookieName())!;
    const attrs = line.split(";").map((s) => s.trim().toLowerCase());
    expect(attrs).toEqual(
      expect.arrayContaining([
        "path=/",
        "httponly",
        "samesite=lax",
        "max-age=900",
        "secure",
      ]),
    );
    // The office is on HTTPS: the cookie is host-only.
    expect(emailCodeCookieName().startsWith("__Host-")).toBe(true);
    const b = await ask(srv, "pia@example.com");
    expect(b.pending).not.toBe(a.pending);

    const { mail, code } = lastMail("pia@example.com");
    expectCodeInMail(mail, code);
    expect(mail.text).toContain(mail.vars.link!);
    expect(mail.text.indexOf(code)).toBeLessThan(
      mail.text.indexOf(mail.vars.link!),
    );
  });

  it("every language's sign-in mail has the code in its subject and alone on its first line, then the link", async () => {
    await office();
    const token = "A".repeat(43);
    const code = emailCodeOf(token);
    for (const { code: language } of SUPPORTED_LANGUAGES) {
      sent.length = 0;
      const r = await sendMail("signIn", "pia@example.com", {
        memberName: "Pia",
        officeName: "Acme Labs",
        token,
        code,
        language,
      });
      expect({ language, ok: r.ok }).toEqual({ language, ok: true });
      const mail = sent[0];
      expectCodeInMail(mail, code);
      expect(mail.text).toContain(`/i/${token}`);
    }
  });
});

describe("the code page", () => {
  it("is the same with and without the pending cookie, is not stored, and mails nothing", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const mails = sent.length;
    const withCookie = await srv.http("/auth/email-code", {
      headers: cookieHeader({ pending }),
    });
    const without = await srv.http("/auth/email-code");
    expect(withCookie.status).toBe(200);
    expect(withCookie.headers.get("cache-control")).toContain("no-store");
    const html = await withCookie.text();
    expect(await without.text()).toBe(html);
    const form = html.match(
      /<form[^>]*action="\/auth\/email-code"[^>]*>[\s\S]*?<\/form>/,
    )?.[0];
    expect(form).toBeDefined();
    expect(form).toMatch(/method="POST"/i);
    const input = form!.match(/<input[^>]*name="code"[^>]*>/)?.[0];
    expect(input).toBeDefined();
    expect(input).toContain('autocomplete="one-time-code"');
    expect(input).toContain('inputmode="numeric"');
    await _testEmailSignInIdle();
    expect(sent.length).toBe(mails);
  });
});

describe("POST /auth/email-code", () => {
  it("signs in the browser that asked, once, as an email session; the pending cookie goes and the link is spent", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");
    const before = listActiveSessionsForUserId(pia.id).length;

    const res = await submit(srv, code, { pending });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(sessionUser(res)).toBe("Pia");
    const sessions = listActiveSessionsForUserId(pia.id);
    expect(sessions.length).toBe(before + 1);
    expect(sessions.filter((s) => s.source === "email").length).toBe(1);
    // The pending cookie is cleared.
    const clear = setCookieLine(res, emailCodeCookieName());
    expect(clear).toBeDefined();
    expect(clear!.toLowerCase()).toMatch(/max-age=0|expires=thu, 01 jan 1970/);
    expect(peekInvite(token)).toMatchObject({ error: "consumed" });

    // The same code again signs nobody in.
    const again = await submit(srv, code, { pending });
    expect(again.status).toBe(400);
    expect(sessionUser(again)).toBeNull();
  });

  it("signs in a member who never signed in, and confirms their address", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", "neo@example.com");
    const { pending } = await ask(srv, "neo@example.com");
    const { code } = lastMail("neo@example.com");
    const res = await submit(srv, code, { pending });
    expect(sessionUser(res)).toBe("Neo");
    expect(getMemberEmail(id)?.confirmedAt ?? null).not.toBeNull();
  });

  it("takes the code with spaces, dashes or the mail's words around it", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const { code } = lastMail("pia@example.com");
    const res = await submit(
      srv,
      `${code.slice(0, 3)}-${code.slice(3, 6)} ${code.slice(6)} is your code`,
      { pending },
    );
    expect(sessionUser(res)).toBe("Pia");
  });

  it("a link opened first spends the code", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");
    expect((await acceptForm(srv, token)).status).toBe(302);
    const res = await submit(srv, code, { pending });
    expect(res.status).toBe(400);
    expect(sessionUser(res)).toBeNull();
  });

  it("gives one answer to every refusal, and no refusal writes to disk", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    await confirmedMember(srv, owner, "Zed", "zed@example.com");
    const invitesFile = join(srv.stateRoot, "invites.json");
    const cases: [string, Answer][] = [];

    // A live row: Pia asked in this browser.
    const pia = await ask(srv, "pia@example.com");
    const piaMail = lastMail("pia@example.com");
    // A stranger's address: the answer set a cookie, no row holds it.
    const stranger = await ask(srv, "nobody@example.com");

    const fileBefore = readFileSync(invitesFile, "utf8");
    const statBefore = statSync(invitesFile);
    cases.push([
      "wrong code",
      await answer(await submit(srv, wrongOf(piaMail.code), pia)),
    ]);
    cases.push(["no cookie", await answer(await submit(srv, piaMail.code))]);
    cases.push([
      "forged cookie",
      await answer(
        await submit(srv, piaMail.code, { pending: "x".repeat(43) }),
      ),
    ]);
    cases.push([
      "stranger",
      await answer(await submit(srv, piaMail.code, stranger)),
    ]);
    cases.push(["no code", await answer(await submit(srv, "hello", pia))]);
    // No refusal so far wrote the file.
    expect(readFileSync(invitesFile, "utf8")).toBe(fileBefore);
    expect(statSync(invitesFile).mtimeMs).toBe(statBefore.mtimeMs);
    expect(statSync(invitesFile).ino).toBe(statBefore.ino);
    // The enabling condition: the row still signs in with its code.
    expect(isLive(piaMail.token)).toBe(true);

    // Replaced: Pia asks again in another browser; the first browser's
    // cookie and code are dead.
    await ask(srv, "pia@example.com");
    cases.push([
      "replaced",
      await answer(await submit(srv, piaMail.code, pia)),
    ]);

    // Address taken away by an owner.
    const zed = await ask(srv, "zed@example.com");
    const zedMail = lastMail("zed@example.com");
    const del = await api(srv, "/api/users/Zed/email", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(del.status).toBeLessThan(300);
    cases.push([
      "address removed",
      await answer(await submit(srv, zedMail.code, zed)),
    ]);

    // A member removed.
    await confirmedMember(srv, owner, "Ana", "ana@example.com");
    const ana = await ask(srv, "ana@example.com");
    const anaMail = lastMail("ana@example.com");
    const gone = await api(srv, "/api/users/Ana", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(gone.status).toBeLessThan(300);
    cases.push([
      "member removed",
      await answer(await submit(srv, anaMail.code, ana)),
    ]);

    // Expired.
    const late = await ask(srv, "pia@example.com");
    const lateMail = lastMail("pia@example.com");
    setSystemTime(new Date(Date.now() + EMAIL_LINK_TTL_MS + MIN));
    cases.push([
      "expired",
      await answer(await submit(srv, lateMail.code, late)),
    ]);
    setSystemTime();

    const first = cases[0][1];
    expect(first.status).toBe(400);
    for (const [name, a] of cases) {
      expect({ name, a }).toEqual({ name, a: first });
      expect(a.body).not.toContain("example.com");
      expect(a.body).not.toContain("Pia");
    }
    // The refusal page offers the code form again.
    expect(first.body).toMatch(/<form[^>]*action="\/auth\/email-code"/);
  });

  it("5 wrong tries kill the code and leave the link working; 4 do not", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");

    const a = await ask(srv, "pia@example.com");
    const aMail = lastMail("pia@example.com");
    for (let i = 0; i < 4; i++)
      expect((await submit(srv, wrongOf(aMail.code), a)).status).toBe(400);
    expect(sessionUser(await submit(srv, aMail.code, a))).toBe("Pia");

    const b = await ask(srv, "pia@example.com");
    const bMail = lastMail("pia@example.com");
    for (let i = 0; i < 5; i++)
      expect((await submit(srv, wrongOf(bMail.code), b)).status).toBe(400);
    const dead = await submit(srv, bMail.code, b);
    expect(dead.status).toBe(400);
    expect(sessionUser(dead)).toBeNull();
    // The link in the same mail still signs in.
    const link = await acceptForm(srv, bMail.token);
    expect(link.status).toBe(302);
    expect(sessionUser(link)).toBe("Pia");
  });

  it("in a browser signed in as another member: a wrong code gets the plain refusal, the right one the conflict page, and the session stays", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const zed = await srv.seedMember("Zed");
    const { pending } = await ask(srv, "pia@example.com", {
      session: zed.rawSessionId,
    });
    const { token, code } = lastMail("pia@example.com");

    const plain = await answer(await submit(srv, wrongOf(code), { pending }));
    const wrong = await answer(
      await submit(srv, wrongOf(code), { pending, session: zed.rawSessionId }),
    );
    // A wrong code never names the member the address belongs to.
    expect(wrong).toEqual(plain);

    const right = await submit(srv, code, {
      pending,
      session: zed.rawSessionId,
    });
    expect(right.status).toBe(409);
    expect(setCookieValue(right, sessionCookieName())).toBeNull();
    expect(validateSession(zed.rawSessionId)?.username).toBe("Zed");
    // Nothing was spent: the link still works.
    expect(isLive(token)).toBe(true);
  });

  it("a browser signed in as the same member signs in again", async () => {
    const { srv, owner } = await office();
    const pia = await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com", {
      session: pia.session,
    });
    const { code } = lastMail("pia@example.com");
    const res = await submit(srv, code, { pending, session: pia.session });
    expect(res.status).toBe(302);
    expect(sessionUser(res)).toBe("Pia");
  });

  it("refuses a post from another origin and spends nothing", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");
    const res = await submit(srv, code, {
      pending,
      origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
    expect(sessionUser(res)).toBeNull();
    expect(isLive(token)).toBe(true);
    // The enabling condition: the same post from the office's origin works.
    expect(sessionUser(await submit(srv, code, { pending }))).toBe("Pia");
  });
});

// The code block of an /i/ page, or null.
function codeBlock(html: string): string | null {
  const m = html.match(/<([a-z]+)[^>]*data-email-code[^>]*>([\s\S]*?)<\/\1>/);
  return m ? m[2].replace(/<[^>]+>/g, "").trim() : null;
}

describe("a restart", () => {
  it("ends a pending code; the link in the same mail still signs in", async () => {
    const o = await office();
    await confirmedMember(o.srv, o.owner, "Pia", "pia@example.com");
    const { pending } = await ask(o.srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");
    // The enabling condition: before the restart, /i/ in another browser
    // shows the code.
    const before = await (await o.srv.http(`/i/${token}`)).text();
    expect(codeBlock(before)).toBe(code);

    const srv = (fx.server = await o.srv.restart());
    const after = await srv.http(`/i/${token}`);
    expect(after.status).toBe(200);
    const html = await after.text();
    expect(html).toMatch(/<form method="POST" action="\/auth\/accept">/);
    expect(html).not.toContain("data-email-code");

    const res = await submit(srv, code, { pending });
    expect(res.status).toBe(400);
    expect(sessionUser(res)).toBeNull();
    const link = await acceptForm(srv, token);
    expect(link.status).toBe(302);
    expect(sessionUser(link)).toBe("Pia");
  });
});

describe("GET /i/ of a wall link", () => {
  it("in another browser shows the code before the sign-in form; in the browser that asked it does not", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");

    const other = await srv.http(`/i/${token}`, {
      headers: { "User-Agent": IOS_UA.safari },
    });
    expect(other.status).toBe(200);
    expect(other.headers.get("cache-control")).toContain("no-store");
    expect(other.headers.get("vary")?.toLowerCase()).toContain("cookie");
    const html = await other.text();
    expect(codeBlock(html)).toBe(code);
    const form = html.search(/<form method="POST" action="\/auth\/accept">/);
    expect(form).toBeGreaterThan(-1);
    expect(html.indexOf("data-email-code")).toBeLessThan(form);

    // A browser that asked for someone else holds another pending cookie.
    const elsewhere = await ask(srv, "nobody@example.com");
    const third = await srv.http(`/i/${token}`, {
      headers: cookieHeader({ pending: elsewhere.pending }),
    });
    expect(codeBlock(await third.text())).toBe(code);

    const same = await srv.http(`/i/${token}`, {
      headers: cookieHeader({ pending }),
    });
    expect(same.status).toBe(200);
    const sameHtml = await same.text();
    expect(sameHtml).not.toContain("data-email-code");
    expect(sameHtml).not.toContain(code);
    // Nothing was spent by the GETs.
    expect(isLive(token)).toBe(true);
  });

  it("in another app's browser the code leads and the in-app notice follows", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    await ask(srv, "pia@example.com");
    const { token, code } = lastMail("pia@example.com");
    const page = await srv.http(`/i/${token}`, {
      headers: { "User-Agent": IOS_UA.instagram },
    });
    const html = await page.text();
    expect(codeBlock(html)).toBe(code);
    expect(html.indexOf("data-in-app-notice")).toBeGreaterThan(-1);
    expect(html.indexOf("data-email-code")).toBeLessThan(
      html.indexOf("data-in-app-notice"),
    );
  });

  it("a link with no asking browser shows no code", async () => {
    await office();
    const { rawToken } = await mintMemberLink("Ines");
    const res = await fetchPage(rawToken);
    expect(res.status).toBe(200);
    const html = await res.text();
    // The ordinary accept page, without the code.
    expect(html).toMatch(/<form method="POST" action="\/auth\/accept">/);
    expect(html).not.toContain("data-email-code");
    expect(html).not.toContain(emailCodeOf(rawToken));
  });
});

function fetchPage(token: string, ua?: string, session?: string) {
  return fx.server!.http(`/i/${token}`, {
    redirect: "manual",
    headers: { ...(ua ? { "User-Agent": ua } : {}) },
    ...(session ? { rawSessionId: session } : {}),
  });
}

describe("a spent or expired link in a signed-out browser", () => {
  const cardOf = (html: string) =>
    html.match(/<main class="card">([\s\S]*?)<\/main>/)?.[1] ?? null;

  it("a spent wall link on an iPhone: the card, the Home Screen line, then the email form", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    await ask(srv, "pia@example.com");
    const { token } = lastMail("pia@example.com");
    await acceptForm(srv, token);

    const res = await fetchPage(token, IOS_UA.safari);
    expect(res.status).toBe(410);
    const card = cardOf(await res.text());
    expect(card).not.toBeNull();
    expect(hasEmailForm(card!)).toBe(true);
    const hint = card!.indexOf("data-home-screen-hint");
    expect(hint).toBeGreaterThan(-1);
    expect(hint).toBeLessThan(card!.search(/<form[^>]*\/auth\/email-link/));

    // Not an iPhone: the form, no Home Screen line.
    const desk = cardOf(await (await fetchPage(token, DESKTOP_UA)).text());
    expect(hasEmailForm(desk!)).toBe(true);
    expect(desk).not.toContain("data-home-screen-hint");

    // Email sign-in off: neither.
    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    const off = cardOf(await (await fetchPage(token, IOS_UA.safari)).text());
    expect(off).not.toBeNull();
    expect(hasEmailForm(off!)).toBe(false);
    expect(off).not.toContain("data-home-screen-hint");
  });

  it("a spent owner link on an iPhone gets the same page; a signed-in browser still goes to the office", async () => {
    await office();
    const { rawToken } = await mintMemberLink("Ines");
    const accepted = await acceptForm(fx.server!, rawToken);
    expect(accepted.status).toBe(302);
    const session = setCookieValue(accepted, sessionCookieName())!;

    const res = await fetchPage(rawToken, IOS_UA.safari);
    expect(res.status).toBe(410);
    const card = cardOf(await res.text());
    expect(card).not.toBeNull();
    expect(card).toContain("data-home-screen-hint");
    expect(hasEmailForm(card!)).toBe(true);

    const signedIn = await fetchPage(rawToken, IOS_UA.safari, session);
    expect(signedIn.status).toBe(302);
    expect(signedIn.headers.get("location")).toBe("/");
  });

  it("an expired owner link keeps its renewal button inside the card", async () => {
    await office();
    const { rawToken } = await mintExpiredLink("Ines");
    const res = await fetchPage(rawToken, IOS_UA.safari);
    expect(res.status).toBe(410);
    const card = cardOf(await res.text());
    expect(card).not.toBeNull();
    expect(card).toMatch(/<form[^>]*action="\/auth\/invite-renewal"/);
    expect(card).toContain("data-home-screen-hint");
  });
});

describe("the wall", () => {
  async function wall(srv: TestServer, pending?: string): Promise<string> {
    const res = await srv.http("/agents", {
      headers: { Accept: "text/html", ...cookieHeader({ pending }) },
    });
    expect(res.status).toBe(401);
    return res.text();
  }
  const codeLink = (html: string) =>
    /<a[^>]*href="\/auth\/email-code"/.test(html);

  it("offers I have a code only with the pending cookie and email sign-in live", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const { pending } = await ask(srv, "pia@example.com");
    expect(codeLink(await wall(srv, pending))).toBe(true);
    expect(codeLink(await wall(srv))).toBe(false);
    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    expect(codeLink(await wall(srv, pending))).toBe(false);
  });

  it("holds the Home Screen line only when email sign-in is off, shown only in a Home Screen app on iOS", async () => {
    const { srv, owner } = await office();
    const on = await wall(srv);
    expect(on).not.toContain("data-standalone-hint");
    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    const off = await wall(srv);
    expect(off).toContain("data-standalone-hint");
    // Keyed on a CSS feature of iOS and the standalone display mode, never
    // on the user agent.
    const style = off.match(/<style>[\s\S]*?<\/style>/)?.[0] ?? "";
    const supports = style.indexOf("@supports (-webkit-touch-callout: none)");
    expect(supports).toBeGreaterThan(-1);
    expect(
      style.indexOf("@media (display-mode: standalone)", supports),
    ).toBeGreaterThan(supports);
  });
});
