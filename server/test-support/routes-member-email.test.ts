// Member sign-in email and the office's mail routes (task 3be8a01f, part 2).
//
// What this freezes, over HTTP against the real routes:
//   - only an office owner's browser session sets or removes an email or the
//     mail account; a member reads only their own; an API token reaches none
//     of it (an agent or token that could set an email it reads could sign
//     itself in as that member);
//   - one address per office, compared after normalizing;
//   - a member who signed in before gets a confirm link at the NEW address,
//     and the old confirmed address gets a notice; a member who never signed
//     in gets no mail; the same confirmed address again changes nothing;
//   - a change or a removal kills the pending confirm link;
//   - the confirm link works only while the member still holds the address
//     it was sent to (task ad870d94): in a signed-out browser it signs the
//     member in and confirms the address, once, whether or not email sign-in
//     is on; in the member's own browser it only confirms; in another
//     member's browser it does nothing; the confirm audit row is written only
//     when the address was really confirmed;
//   - the test mail goes to the owner's own address and carries their confirm
//     link while it is unconfirmed;
//   - deleting a member removes their address; a restored member has none.
//
// Seam: startTestServer() with a configured Public URL, the mail transport
// replaced by a capture (setMailTransportForTest). Zero LLM.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import type { SeededIdentity } from "./harness.ts";
import {
  buildPublicOrigin,
  confirmEmailInvite,
  listActiveSessionsForUserId,
  listInvites,
  peekInvite,
  validateSession,
} from "../auth.ts";
import { officeAuditStore } from "../audit-store.ts";
import { emailSignInLive } from "../mail/email-sign-in-settings.ts";
import {
  setMailTransportForTest,
  type OutgoingMail,
} from "../mail/mail-send.ts";
import {
  addressHash,
  findMemberByEmail,
  getMemberEmail,
  setMemberEmail,
  MAIL_DIR,
  MEMBER_EMAILS_FILE,
  _testResetMemberEmails,
} from "../mail/member-emails.ts";
import { chmodSync, readFileSync, writeFileSync } from "fs";
import { mintApiToken } from "../api-tokens.ts";
import { getUserByName } from "../users.ts";
import * as persistence from "../persistence.ts";
import { STATE_ROOT } from "../config.ts";
import { mintMemberLink } from "./member-link.ts";

const ORIGIN = "https://office.example.test";
const PASSWORD = "pw-SECRET-7f3a91";

let server: TestServer | null = null;
let sent: OutgoingMail[] = [];
let failSends = false;
let writeSpy: { mockRestore(): void } | null = null;

afterEach(async () => {
  writeSpy?.mockRestore();
  writeSpy = null;
  try {
    setMailTransportForTest(null);
  } catch {
    // The stub throws; nothing to undo then.
  }
  sent = [];
  failSends = false;
  await server?.stop();
  server = null;
});

function capture() {
  setMailTransportForTest(async (mail) => {
    if (failSends) throw new Error("550 mailbox unavailable");
    sent.push(mail);
  });
}

async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    session?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    rawSessionId: init.session,
    headers: {
      ...(init.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { text };
  }
  return { status: res.status, body };
}

function code(r: { body: Record<string, unknown> }): unknown {
  return (r.body.error as { code?: unknown } | undefined)?.code;
}

// An office with external access and a configured https Public URL, an
// owner, and mail set up (a loopback relay; the transport is captured).
async function office(
  opts: { mail?: boolean; publicUrl?: boolean } = {},
): Promise<{ srv: TestServer; owner: SeededIdentity }> {
  let srv = (server = await startTestServer());
  const owner = await srv.seedOwner("Morgan");
  if (opts.publicUrl !== false) {
    const r = await api(srv, "/api/office/access", {
      method: "PUT",
      session: owner.rawSessionId,
      body: { externalAccess: true, publicOrigin: ORIGIN },
    });
    if (r.status !== 200) throw new Error(`access PUT: ${r.status}`);
    srv = server = await srv.restart();
    if (buildPublicOrigin().origin !== ORIGIN)
      throw new Error("public origin not set");
  }
  capture();
  if (opts.mail !== false) {
    const r = await api(srv, "/api/mail-settings", {
      method: "PUT",
      session: owner.rawSessionId,
      body: {
        host: "127.0.0.1",
        port: 2525,
        tls: "none",
        user: "office@example.com",
        password: PASSWORD,
        from: "office@example.com",
      },
    });
    if (r.status !== 200) throw new Error(`mail PUT: ${r.status}`);
  }
  return { srv, owner };
}

// A member who never signed in (created by an owner, no link accepted).
async function pendingMember(
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
): Promise<string> {
  const r = await api(srv, "/api/users", {
    method: "POST",
    session: owner.rawSessionId,
    body: { name, role: "member" },
  });
  if (r.status >= 300) throw new Error(`create ${name}: ${r.status}`);
  const u = getUserByName(name);
  if (!u?.pendingSignIn) throw new Error(`${name} should be pending`);
  return u.id;
}

function setEmail(
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
  email: string,
) {
  return api(srv, `/api/users/${encodeURIComponent(name)}/email`, {
    method: "PUT",
    session: owner.rawSessionId,
    body: { email },
  });
}

function readEmail(srv: TestServer, session: string, name: string) {
  return api(srv, `/api/users/${encodeURIComponent(name)}/email`, {
    session,
  });
}

function tokenOf(mail: OutgoingMail): string {
  const link = mail.vars.link ?? "";
  expect(link.startsWith(`${ORIGIN}/i/`)).toBe(true);
  expect(mail.text).toContain(link);
  return link.slice(`${ORIGIN}/i/`.length);
}

function mailsTo(to: string, kind?: OutgoingMail["kind"]): OutgoingMail[] {
  return sent.filter((m) => m.to === to && (!kind || m.kind === kind));
}

// POST /auth/accept as a browser form post, optionally signed in.
async function acceptForm(
  srv: TestServer,
  token: string,
  session?: string,
): Promise<Response> {
  return srv.http("/auth/accept", {
    method: "POST",
    rawSessionId: session,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
    redirect: "manual",
  });
}

function isLive(token: string): boolean {
  return !("error" in peekInvite(token));
}

// The member a Set-Cookie line signs the browser in as, or null.
function cookieUser(res: Response): string | null {
  const line = res.headers.get("set-cookie");
  const raw = line?.match(/^[^=]+=([^;]*)/)?.[1];
  return raw ? (validateSession(raw)?.userId ?? null) : null;
}

// The audit operations of `userId`'s own sign-in records.
function authAudits(userId: string): string[] {
  return officeAuditStore()
    .list({ actorId: userId })
    .items.map((e) => e.operation)
    .filter((op) => op === "auth.accept" || op === "auth.confirmEmail");
}

describe("member email: who may read and set it", () => {
  it("an owner sets and reads any member's; a member reads only their own and sets none; an API token reaches none", async () => {
    const { srv, owner } = await office();
    const pia = await srv.seedMember("Pia");
    const ana = await srv.seedMember("Ana");

    const set = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect(set.status).toBe(200);
    expect(await readEmail(srv, owner.rawSessionId, "Pia")).toMatchObject({
      status: 200,
      body: { email: "pia@example.com", confirmed: false },
    });
    expect(await readEmail(srv, pia.rawSessionId, "Pia")).toMatchObject({
      status: 200,
      body: { email: "pia@example.com" },
    });

    // Another member: no read. The member: no write, not even their own.
    expect((await readEmail(srv, ana.rawSessionId, "Pia")).status).toBe(403);
    for (const method of ["PUT", "DELETE"]) {
      const r = await api(srv, "/api/users/Pia/email", {
        method,
        session: pia.rawSessionId,
        body: method === "PUT" ? { email: "evil@example.com" } : undefined,
      });
      expect({ method, status: r.status }).toEqual({ method, status: 403 });
    }

    // The owner's own full-access API token: refused on every route.
    const { token } = await mintApiToken({
      userId: getUserByName("Morgan")!.id,
      name: "t",
      expiresInDays: null,
    });
    const bearer = { Authorization: `Bearer ${token}` };
    const calls: [string, string, unknown][] = [
      ["GET", "/api/users/Pia/email", undefined],
      ["PUT", "/api/users/Pia/email", { email: "evil@example.com" }],
      ["DELETE", "/api/users/Pia/email", undefined],
      ["GET", "/api/mail-settings", undefined],
      [
        "PUT",
        "/api/mail-settings",
        {
          host: "127.0.0.1",
          port: 25,
          tls: "none",
          user: "x@evil.example",
          password: "x",
          from: "x@evil.example",
        },
      ],
      ["DELETE", "/api/mail-settings", undefined],
      ["POST", "/api/mail-settings/test", undefined],
    ];
    for (const [method, path, body] of calls) {
      const r = await api(srv, path, { method, body, headers: bearer });
      expect({ method, path, status: r.status }).toEqual({
        method,
        path,
        status: 403,
      });
    }
    // Nothing the token tried took effect.
    expect(getMemberEmail(getUserByName("Pia")!.id)?.email).toBe(
      "pia@example.com",
    );
  });
});

describe("member email: the address", () => {
  it("is normalized, refused when invalid, and held by one member only", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    await srv.seedMember("Ana");

    expect(
      (await setEmail(srv, owner, "Pia", "  Pia@Example.COM ")).status,
    ).toBe(200);
    expect(getMemberEmail(getUserByName("Pia")!.id)?.email).toBe(
      "pia@example.com",
    );

    const bad = await setEmail(
      srv,
      owner,
      "Ana",
      "ana@example.com\r\nBcc: x@y.z",
    );
    expect([bad.status, code(bad)]).toEqual([422, "invalid_email"]);

    const taken = await setEmail(srv, owner, "Ana", "PIA@example.com");
    expect([taken.status, code(taken)]).toEqual([409, "email_taken"]);
    expect(getMemberEmail(getUserByName("Ana")!.id)).toBeNull();
    expect(findMemberByEmail("pia@example.com")).toBe(getUserByName("Pia")!.id);
  });

  it("survives a restart", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    await setEmail(srv, owner, "Pia", "pia@example.com");
    server = await srv.restart();
    expect(getMemberEmail(getUserByName("Pia")!.id)?.email).toBe(
      "pia@example.com",
    );
  });
});

describe("member email: which mail goes out", () => {
  it("a member who signed in before gets a confirm link at the new address", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    const r = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect(r.body).toMatchObject({
      email: "pia@example.com",
      confirmed: false,
      mailed: "confirm",
    });
    const mails = mailsTo("pia@example.com", "confirm");
    expect(mails.length).toBe(1);
    expect(sent.length).toBe(1);
    expect(isLive(tokenOf(mails[0]))).toBe(true);
  });

  it("a member who never signed in gets no mail, and none is needed", async () => {
    const { srv, owner } = await office({ mail: false });
    await pendingMember(srv, owner, "Pia");
    const r = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ confirmed: false, mailed: "none" });
    expect(sent).toEqual([]);
  });

  it("with no mail set up, a member who signed in before cannot get an email, and nothing is saved", async () => {
    const { srv, owner } = await office({ mail: false });
    await srv.seedMember("Pia");
    const r = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect([r.status, code(r)]).toEqual([409, "mail_not_set_up"]);
    expect(getMemberEmail(getUserByName("Pia")!.id)).toBeNull();
  });

  it("with no configured Public URL, no confirm link goes out, and nothing is saved", async () => {
    const { srv, owner } = await office({ publicUrl: false });
    await srv.seedMember("Pia");
    const r = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect([r.status, code(r)]).toEqual([409, "public_url_needed"]);
    expect(sent).toEqual([]);
    expect(getMemberEmail(getUserByName("Pia")!.id)).toBeNull();
  });

  it("the same unconfirmed address again sends a new confirm link and kills the old one", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    await setEmail(srv, owner, "Pia", "pia@example.com");
    const first = tokenOf(mailsTo("pia@example.com", "confirm")[0]);
    const again = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect(again.body).toMatchObject({ mailed: "confirm" });
    const confirms = mailsTo("pia@example.com", "confirm");
    expect(confirms.length).toBe(2);
    expect(isLive(tokenOf(confirms[1]))).toBe(true);
    expect(isLive(first)).toBe(false);
  });

  it("a failed send answers 502 with the SMTP error, keeps the address, and the owner can send again", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    failSends = true;
    const r = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect([r.status, code(r)]).toEqual([502, "mail_failed"]);
    expect(JSON.stringify(r.body)).toContain("550");
    expect(JSON.stringify(r.body)).not.toContain(PASSWORD);
    expect(getMemberEmail(getUserByName("Pia")!.id)?.email).toBe(
      "pia@example.com",
    );
    const settings = await api(srv, "/api/mail-settings", {
      session: owner.rawSessionId,
    });
    expect(JSON.stringify(settings.body.lastError)).toContain("550");

    failSends = false;
    const again = await setEmail(srv, owner, "Pia", "pia@example.com");
    expect(again.body).toMatchObject({ mailed: "confirm" });
  });
});

describe("member email: the confirm link", () => {
  async function piaWithLink() {
    const o = await office();
    const pia = await o.srv.seedMember("Pia");
    const piaId = getUserByName("Pia")!.id;
    await setEmail(o.srv, o.owner, "Pia", "pia@example.com");
    const token = tokenOf(mailsTo("pia@example.com", "confirm")[0]);
    return { ...o, pia, piaId, token };
  }

  it("the page shows what it confirms, offers a signed-out browser the way in, and spends nothing", async () => {
    const { srv, token } = await piaWithLink();
    expect(peekInvite(token)).toMatchObject({
      confirm: { address: "pia@example.com" },
    });
    const page = await srv.http(`/i/${token}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("pia@example.com");
    // Not a dead end: a form that posts this token to the accept route.
    const form = html.match(
      /<form method="POST" action="\/auth\/accept">([\s\S]*?)<\/form>/,
    );
    expect(form).not.toBeNull();
    expect(form![1]).toContain(`name="token" value="${token}"`);
    expect(form![1]).toMatch(/<button type="submit"/);
    expect(isLive(token)).toBe(true);
  });

  it("a signed-out browser is signed in as the member and confirms the address, once", async () => {
    const { srv, piaId, token } = await piaWithLink();
    // Email sign-in is off in this office: the link does not lean on it.
    expect(emailSignInLive()).toBe(false);
    const before = listActiveSessionsForUserId(piaId).length;
    const res = await acceptForm(srv, token);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(cookieUser(res)).toBe(piaId);
    const sessions = listActiveSessionsForUserId(piaId);
    expect(sessions.length).toBe(before + 1);
    expect(sessions.filter((x) => x.source === "email").length).toBe(1);
    expect(getMemberEmail(piaId)).toMatchObject({
      email: "pia@example.com",
      confirmedAt: expect.any(Number),
    });
    expect(peekInvite(token)).toEqual({ error: "consumed", confirmLink: true });
    expect(authAudits(piaId).sort()).toEqual([
      "auth.accept",
      "auth.confirmEmail",
    ]);
    // The link works once.
    const again = await acceptForm(srv, token);
    expect(again.headers.get("set-cookie")).toBeNull();
    expect(listActiveSessionsForUserId(piaId).length).toBe(before + 1);
  });

  it("when the confirm cannot be saved, a signed-out browser is still signed in and nothing records a confirm", async () => {
    const { srv, piaId, token } = await piaWithLink();
    chmodSync(MAIL_DIR, 0o500); // the confirm write fails
    let res: Response;
    try {
      res = await acceptForm(srv, token);
    } finally {
      chmodSync(MAIL_DIR, 0o700);
    }
    expect(res.status).toBe(302);
    expect(cookieUser(res)).toBe(piaId);
    expect(getMemberEmail(piaId)).toMatchObject({
      email: "pia@example.com",
      confirmedAt: null,
    });
    // A link that signs in works once, confirmed or not.
    expect(peekInvite(token)).toEqual({ error: "consumed", confirmLink: true });
    expect(authAudits(piaId)).toEqual(["auth.accept"]);
  });

  it("a browser signed in as another member is refused and the link stays unused", async () => {
    const { srv, piaId, token } = await piaWithLink();
    const ana = await srv.seedMember("Ana");
    const res = await acceptForm(srv, token, ana.rawSessionId);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(isLive(token)).toBe(true);
    expect(getMemberEmail(piaId)?.confirmedAt).toBeNull();
  });

  it("the member's own browser confirms the address, with no new session, and the link is spent", async () => {
    const { srv, owner, pia, piaId, token } = await piaWithLink();
    const before = listActiveSessionsForUserId(piaId).length;
    const res = await acceptForm(srv, token, pia.rawSessionId);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(listActiveSessionsForUserId(piaId).length).toBe(before);
    expect(getMemberEmail(piaId)?.confirmedAt).toEqual(expect.any(Number));
    expect(peekInvite(token)).toEqual({ error: "consumed", confirmLink: true });
    expect(
      (await readEmail(srv, owner.rawSessionId, "Pia")).body,
    ).toMatchObject({ email: "pia@example.com", confirmed: true });
  });

  it("a link for an address the member no longer holds confirms nothing and signs no one in", async () => {
    const { srv, piaId, token } = await piaWithLink();
    // The store changed under the live row (no route revoked it).
    const moved = setMemberEmail(piaId, "pia@other.example");
    expect(moved.ok).toBe(true);
    // The page does not offer it either (it would name the new address).
    expect(peekInvite(token)).toEqual({
      error: "not_found",
      confirmLink: true,
    });
    expect(await confirmEmailInvite(token, piaId)).toEqual({
      ok: false,
      error: "address_changed",
    });
    // Nor does it sign a signed-out browser in.
    const before = listActiveSessionsForUserId(piaId).length;
    const res = await acceptForm(srv, token);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(listActiveSessionsForUserId(piaId).length).toBe(before);
    expect(getMemberEmail(piaId)).toMatchObject({
      email: "pia@other.example",
      confirmedAt: null,
    });
  });

  it("an owner's change of address kills the old link; the old confirmed address gets a notice", async () => {
    const { srv, owner, pia, piaId, token } = await piaWithLink();
    await acceptForm(srv, token, pia.rawSessionId);
    expect(getMemberEmail(piaId)?.confirmedAt).toEqual(expect.any(Number));

    // A pending confirm link for a second address, then a third address.
    await setEmail(srv, owner, "Pia", "pia2@example.com");
    const second = tokenOf(mailsTo("pia2@example.com", "confirm")[0]);
    expect(mailsTo("pia@example.com", "notice").length).toBe(1);
    expect(getMemberEmail(piaId)).toMatchObject({
      email: "pia2@example.com",
      confirmedAt: null,
    });

    await setEmail(srv, owner, "Pia", "pia3@example.com");
    expect(isLive(second)).toBe(false);
    // pia2 was never confirmed: no notice to it.
    expect(mailsTo("pia2@example.com", "notice")).toEqual([]);
    const third = tokenOf(mailsTo("pia3@example.com", "confirm")[0]);
    expect(isLive(third)).toBe(true);
    expect(addressHash("pia3@example.com")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the same confirmed address again changes nothing and mails nothing", async () => {
    const { srv, owner, pia, piaId, token } = await piaWithLink();
    await acceptForm(srv, token, pia.rawSessionId);
    const confirmedAt = getMemberEmail(piaId)?.confirmedAt;
    expect(confirmedAt).toEqual(expect.any(Number));
    const before = sent.length;
    const r = await setEmail(srv, owner, "Pia", "PIA@example.com");
    expect(r.body).toMatchObject({ confirmed: true, mailed: "none" });
    expect(sent.length).toBe(before);
    expect(getMemberEmail(piaId)?.confirmedAt).toBe(confirmedAt);
  });

  it("removing the address kills the link and sends the old confirmed address a notice", async () => {
    const { srv, owner, pia, piaId, token } = await piaWithLink();
    await acceptForm(srv, token, pia.rawSessionId);
    await setEmail(srv, owner, "Pia", "pia@example.com"); // no-op, confirmed
    const r1 = await api(srv, "/api/users/Pia/email", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(r1.status).toBeLessThan(300);
    expect(getMemberEmail(piaId)).toBeNull();
    expect(mailsTo("pia@example.com", "notice").length).toBe(1);

    // An unconfirmed address with a live link: removal kills the link.
    await setEmail(srv, owner, "Pia", "pia9@example.com");
    const link = tokenOf(mailsTo("pia9@example.com", "confirm")[0]);
    expect(isLive(link)).toBe(true);
    await api(srv, "/api/users/Pia/email", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(isLive(link)).toBe(false);
    // Gone from the owners' list too, not only dead.
    expect(
      listInvites().filter((i) => i.username === "Pia" && i.kind === "confirm"),
    ).toEqual([]);
    expect(mailsTo("pia9@example.com", "notice")).toEqual([]);
  });
});

describe("member email: the test mail", () => {
  it("needs the owner's own address; while it is unconfirmed the mail carries their confirm link", async () => {
    const { srv, owner } = await office();
    const morganId = getUserByName("Morgan")!.id;
    const none = await api(srv, "/api/mail-settings/test", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect([none.status, code(none)]).toEqual([409, "no_email"]);

    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    const t1 = await api(srv, "/api/mail-settings/test", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect(t1.body).toMatchObject({
      sentTo: "morgan@example.com",
      confirm: true,
    });
    const confirms = mailsTo("morgan@example.com", "confirm");
    const link = tokenOf(confirms[confirms.length - 1]);
    const res = await acceptForm(srv, link, owner.rawSessionId);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(getMemberEmail(morganId)?.confirmedAt).toEqual(expect.any(Number));

    const t2 = await api(srv, "/api/mail-settings/test", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect(t2.body).toMatchObject({
      sentTo: "morgan@example.com",
      confirm: false,
    });
    expect(mailsTo("morgan@example.com", "test").length).toBe(1);
  });

  it("a failed test mail answers with the SMTP error", async () => {
    const { srv, owner } = await office();
    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    failSends = true;
    const r = await api(srv, "/api/mail-settings/test", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect([r.status, code(r)]).toEqual([502, "mail_failed"]);
    expect(JSON.stringify(r.body)).toContain("550");
  });
});

describe("member email: the mail settings routes", () => {
  it("never return the password, keep it on a save without one, and turn mail off on DELETE", async () => {
    const { srv, owner } = await office();
    const read = await api(srv, "/api/mail-settings", {
      session: owner.rawSessionId,
    });
    expect(read.body).toMatchObject({ configured: true, passwordSet: true });
    expect(JSON.stringify(read.body)).not.toContain(PASSWORD);

    const save = await api(srv, "/api/mail-settings", {
      method: "PUT",
      session: owner.rawSessionId,
      body: {
        host: "127.0.0.1",
        port: 2526,
        tls: "none",
        user: "office@example.com",
        from: "office@example.com",
      },
    });
    expect(save.status).toBe(200);
    expect(JSON.stringify(save.body)).not.toContain(PASSWORD);
    expect(save.body).toMatchObject({ port: 2526, passwordSet: true });

    const remote = await api(srv, "/api/mail-settings", {
      method: "PUT",
      session: owner.rawSessionId,
      body: {
        host: "127.attacker.example",
        port: 25,
        tls: "none",
        user: "office@example.com",
        from: "office@example.com",
      },
    });
    expect(remote.status).toBe(422);

    const off = await api(srv, "/api/mail-settings", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(off.status).toBeLessThan(300);
    expect(
      (await api(srv, "/api/mail-settings", { session: owner.rawSessionId }))
        .body,
    ).toMatchObject({ configured: false, passwordSet: false });
  });
});

describe("member email: deleting a member", () => {
  it("removes their address, and a restored member comes back without one", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    const piaId = getUserByName("Pia")!.id;
    await setEmail(srv, owner, "Pia", "pia@example.com");
    const del = await api(srv, "/api/users/Pia", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(del.status).toBeLessThan(300);
    expect(findMemberByEmail("pia@example.com")).toBeNull();
    // The address is free for another member.
    await srv.seedMember("Ana");
    expect((await setEmail(srv, owner, "Ana", "pia@example.com")).status).toBe(
      200,
    );

    const restored = await api(srv, `/api/removed-members/${piaId}/restore`, {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect(restored.status).toBeLessThan(300);
    expect(getMemberEmail(piaId)).toBeNull();
  });

  // Pia has an address; while `broken` names a state file, its writes throw.
  async function withFailingWrites() {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Pia");
    const piaId = getUserByName("Pia")!.id;
    expect((await setEmail(srv, owner, "Pia", "pia@example.com")).status).toBe(
      200,
    );
    const writes = { broken: null as string | null, failed: 0 };
    const real = persistence.atomicWriteFileSync;
    writeSpy = spyOn(persistence, "atomicWriteFileSync").mockImplementation(
      (path, data, mode) => {
        if (path === writes.broken) {
          writes.failed++;
          throw new Error("simulated write failure");
        }
        return real(path, data, mode);
      },
    );
    const call = (method: string, path: string) =>
      api(srv, path, { method, session: owner.rawSessionId });
    return {
      piaId,
      writes,
      remove: () => call("DELETE", "/api/users/Pia"),
      restore: () => call("POST", `/api/removed-members/${piaId}/restore`),
    };
  }

  it("an address the removal could not clear goes at the restore, which is refused while that cannot be saved", async () => {
    const { piaId, writes, remove, restore } = await withFailingWrites();
    writes.broken = MEMBER_EMAILS_FILE;
    expect((await remove()).status).toBe(204);
    expect(writes.failed).toBe(1);
    expect(getMemberEmail(piaId)?.email).toBe("pia@example.com");

    const refused = await restore();
    expect([refused.status, code(refused)]).toEqual([500, "not_saved"]);
    expect(getUserByName("Pia")).toBeUndefined();

    writes.broken = null;
    expect((await restore()).status).toBeLessThan(300);
    expect(getUserByName("Pia")?.id).toBe(piaId);
    expect(getMemberEmail(piaId)).toBeNull();
  });

  it("their address is free also when the removal could not save the end of their sign-in links", async () => {
    const { piaId, writes, remove } = await withFailingWrites();
    await mintMemberLink("Pia");
    writes.broken = join(STATE_ROOT, "invites.json");
    expect((await remove()).status).toBeGreaterThanOrEqual(500);
    expect(writes.failed).toBeGreaterThan(0);
    expect(getUserByName("Pia")).toBeUndefined();
    expect(getMemberEmail(piaId)).toBeNull();
  });
});

describe("member email: a file that does not parse", () => {
  it("is never overwritten: a save answers 500 and the file keeps its bytes; once fixed, the addresses are back", async () => {
    const { srv, owner } = await office({ mail: false });
    await pendingMember(srv, owner, "Pia");
    await pendingMember(srv, owner, "Ana");
    const piaId = getUserByName("Pia")!.id;
    expect((await setEmail(srv, owner, "Pia", "pia@example.com")).status).toBe(
      200,
    );
    const good = readFileSync(MEMBER_EMAILS_FILE, "utf8");

    // A torn or hand-broken file, read cold (as after a restart).
    const broken = good.slice(0, Math.floor(good.length / 2));
    writeFileSync(MEMBER_EMAILS_FILE, broken);
    _testResetMemberEmails();

    const save = await setEmail(srv, owner, "Ana", "ana@example.com");
    expect(save.status).toBe(500);
    const remove = await api(srv, "/api/users/Pia/email", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(remove.status).toBe(500);
    expect(readFileSync(MEMBER_EMAILS_FILE, "utf8")).toBe(broken);

    // A person fixes the file: the next read sees it, with no restart.
    writeFileSync(MEMBER_EMAILS_FILE, good);
    expect(getMemberEmail(piaId)?.email).toBe("pia@example.com");
    expect((await setEmail(srv, owner, "Ana", "ana@example.com")).status).toBe(
      200,
    );
    expect(getMemberEmail(piaId)?.email).toBe("pia@example.com");
  });
});

describe("member email: two saves at once", () => {
  it("a save that finishes after a later one mails nothing and leaves the later address's link alive", async () => {
    const { srv, owner } = await office();
    const pia = await srv.seedMember("Pia");
    const piaId = getUserByName("Pia")!.id;
    await setEmail(srv, owner, "Pia", "pia@example.com");
    await acceptForm(
      srv,
      tokenOf(mailsTo("pia@example.com", "confirm")[0]),
      pia.rawSessionId,
    );
    expect(getMemberEmail(piaId)?.confirmedAt).toEqual(expect.any(Number));

    // Save A (x@) stops in its notice to the old confirmed address; save B
    // (y@) runs to the end meanwhile; then A goes on.
    let releaseNotice!: () => void;
    const noticeHeld = new Promise<void>((r) => (releaseNotice = r));
    let noticeStarted!: () => void;
    const noticeReached = new Promise<void>((r) => (noticeStarted = r));
    setMailTransportForTest(async (mail) => {
      sent.push(mail);
      if (mail.kind === "notice") {
        noticeStarted();
        await noticeHeld;
      }
    });
    const saveA = setEmail(srv, owner, "Pia", "x@example.com");
    await noticeReached;
    const saveB = await setEmail(srv, owner, "Pia", "y@example.com");
    expect(saveB.body).toMatchObject({
      email: "y@example.com",
      mailed: "confirm",
    });
    const yLink = tokenOf(mailsTo("y@example.com", "confirm")[0]);
    releaseNotice();
    const a = await saveA;

    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ email: "y@example.com", mailed: "none" });
    expect(mailsTo("x@example.com", "confirm")).toEqual([]);
    expect(isLive(yLink)).toBe(true);
    expect(getMemberEmail(piaId)?.email).toBe("y@example.com");
  });
});
