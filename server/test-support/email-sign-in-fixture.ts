// Shared set-up for the email sign-in tests over HTTP (task 3be8a01f): an
// office with a configured Public URL, mail set up with the transport
// replaced by a capture, the owner's own address confirmed and the switch on.
// Call resetEmailFixture() from afterEach.

import { expect, setSystemTime } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import {
  startTestServer,
  type StartTestServerOpts,
  type TestServer,
} from "./harness.ts";
import type { SeededIdentity } from "./harness.ts";
import {
  buildPublicOrigin,
  emailCodeCookieName,
  listInvites,
  peekInvite,
  sessionCookieName,
} from "../auth.ts";
import {
  setMailTransportForTest,
  type OutgoingMail,
} from "../mail/mail-send.ts";
import { getMemberEmail, MAIL_DIR } from "../mail/member-emails.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import { _testEmailSignInIdle } from "../mail/email-sign-in-queue.ts";
import { setOnEmailSignInCap } from "../mail/email-sign-in.ts";
import { getUserByName } from "../users.ts";

export const ORIGIN = "https://office.example.test";
export const MIN = 60_000;

// The running server and the captured mails of the current case.
export const fx: { server: TestServer | null } = { server: null };
export const sent: OutgoingMail[] = [];

// Call from afterEach: undoes the case's stubs and stops its server.
export async function resetEmailFixture(): Promise<void> {
  try {
    setMailTransportForTest(null);
    _testSetEmailLinkClock(null);
    setOnEmailSignInCap(() => {});
  } catch {
    // Stubs: nothing to undo.
  }
  setSystemTime();
  try {
    chmodSync(MAIL_DIR, 0o700);
  } catch {
    // No mail dir in this case.
  }
  sent.length = 0;
  await fx.server?.stop();
  fx.server = null;
}

export function capture() {
  setMailTransportForTest(async (mail) => {
    sent.push(mail);
  });
}

export async function api(
  srv: TestServer,
  path: string,
  init: { method?: string; session?: string; body?: unknown } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    rawSessionId: init.session,
    headers:
      init.body !== undefined ? { "Content-Type": "application/json" } : {},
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

export function code(r: { body: Record<string, unknown> }): unknown {
  return (r.body.error as { code?: unknown } | undefined)?.code;
}

export function setEmail(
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

export function setSwitch(
  srv: TestServer,
  owner: SeededIdentity,
  enabled: boolean,
) {
  return api(srv, "/api/email-sign-in", {
    method: "PUT",
    session: owner.rawSessionId,
    body: { enabled },
  });
}

export function readSwitch(srv: TestServer, owner: SeededIdentity) {
  return api(srv, "/api/email-sign-in", { session: owner.rawSessionId });
}

export function tokenOf(mail: OutgoingMail): string {
  const link = mail.vars.link ?? "";
  expect(link.startsWith(`${ORIGIN}/i/`)).toBe(true);
  expect(mail.text).toContain(link);
  return link.slice(`${ORIGIN}/i/`.length);
}

// The wall row's raw token from a sign-in mail (task c87cb819). The mail
// carries the code only: no /i/ link and no token in its subject or text.
// The token is the one the job handed sendMail (vars.token), which the relay
// needs to derive the code.
export function wallTokenOf(mail: OutgoingMail): string {
  expect(mail.kind).toBe("signIn");
  const token = mail.vars.token ?? "";
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(mail.text).not.toContain("/i/");
  expect(mail.text).not.toContain(token);
  expect(mail.subject).not.toContain(token);
  return token;
}

// A wall row is unspent and live: it shows in the owners' invites list.
// (peekInvite answers not_found for every wall row: /i/ never opens one.)
export function wallRowLive(token: string): boolean {
  return listInvites().some(
    (i) => i.kind === "email" && i.tokenPrefix === token.slice(0, 8),
  );
}

// The pending cookie a wall answer set.
export function pendingOf(res: Response): string {
  const name = emailCodeCookieName();
  const line = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  const value = line?.split(";")[0].slice(name.length + 1) ?? "";
  expect(value.length).toBeGreaterThan(0);
  return value;
}

// POST /auth/email-code as the code page's form does, from a browser that
// holds `pending` (and a session, when given).
export function postCode(
  srv: TestServer,
  code: string,
  pending: string,
  session?: string,
) {
  const cookies = [`${emailCodeCookieName()}=${pending}`];
  if (session) cookies.push(`${sessionCookieName()}=${session}`);
  return srv.http("/auth/email-code", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookies.join("; "),
    },
    body: new URLSearchParams({ code }).toString(),
    redirect: "manual",
  });
}

export function mailsTo(
  to: string,
  kind?: OutgoingMail["kind"],
): OutgoingMail[] {
  return sent.filter((m) => m.to === to && (!kind || m.kind === kind));
}

export function isLive(token: string): boolean {
  return !("error" in peekInvite(token));
}

export async function acceptForm(
  srv: TestServer,
  token: string,
  session?: string,
  fields: Record<string, string> = {},
) {
  return srv.http("/auth/accept", {
    method: "POST",
    rawSessionId: session,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, ...fields }).toString(),
    redirect: "manual",
  });
}

// POST /auth/email-link as the wall's form does.
export function postWall(
  srv: TestServer,
  email: string,
  opts: { headers?: Record<string, string>; session?: string } = {},
) {
  return srv.http("/auth/email-link", {
    method: "POST",
    rawSessionId: opts.session,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...opts.headers,
    },
    body: new URLSearchParams({ email }).toString(),
    redirect: "manual",
  });
}

export async function wallAndWait(
  srv: TestServer,
  email: string,
  opts: { headers?: Record<string, string>; session?: string } = {},
) {
  const res = await postWall(srv, email, opts);
  await res.arrayBuffer();
  await _testEmailSignInIdle();
  return res;
}

export async function wallPage(srv: TestServer): Promise<string> {
  const res = await srv.http("/agents", { headers: { Accept: "text/html" } });
  expect(res.status).toBe(401);
  return res.text();
}

export const hasEmailForm = (html: string) =>
  /<form[^>]*action="\/auth\/email-link"/.test(html) &&
  /<input[^>]*name="email"/.test(html);

// The office's mail account.
export async function putMail(
  srv: TestServer,
  owner: SeededIdentity,
): Promise<void> {
  const m = await api(srv, "/api/mail-settings", {
    method: "PUT",
    session: owner.rawSessionId,
    body: {
      host: "127.0.0.1",
      port: 2525,
      tls: "none",
      user: "office@example.com",
      password: "pw-SECRET-7f3a91",
      from: "office@example.com",
    },
  });
  if (m.status !== 200) throw new Error(`mail PUT: ${m.status}`);
}

// Owner Morgan with a confirmed address, mail set up, a configured Public
// URL, and (unless off) the switch on. trustedProxy lands in
// office-config.json before the restart that reads it. `server` goes to
// startTestServer and survives the restart.
export async function office(
  opts: {
    switchOn?: boolean;
    publicUrl?: boolean;
    mail?: boolean;
    trustedProxy?: string;
    server?: StartTestServerOpts;
  } = {},
): Promise<{ srv: TestServer; owner: SeededIdentity }> {
  let srv = (fx.server = await startTestServer(opts.server));
  const owner = await srv.seedOwner("Morgan");
  if (opts.publicUrl !== false) {
    const r = await api(srv, "/api/office/access", {
      method: "PUT",
      session: owner.rawSessionId,
      body: { externalAccess: true, publicOrigin: ORIGIN },
    });
    if (r.status !== 200)
      throw new Error(`access PUT: ${r.status} ${String(code(r))}`);
    if (opts.trustedProxy) {
      const file = join(srv.stateRoot, "office-config.json");
      const cfg = existsSync(file)
        ? JSON.parse(readFileSync(file, "utf8"))
        : {};
      writeFileSync(
        file,
        JSON.stringify({ ...cfg, trustedProxy: opts.trustedProxy }),
      );
    }
    srv = fx.server = await srv.restart();
    if (buildPublicOrigin().origin !== ORIGIN)
      throw new Error("public origin not set");
  }
  capture();
  if (opts.mail !== false) {
    await putMail(srv, owner);
  }
  if (opts.mail !== false && opts.publicUrl !== false) {
    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    const confirm = mailsTo("morgan@example.com", "confirm")[0];
    if (!confirm) throw new Error("no confirm mail for the owner");
    await acceptForm(srv, tokenOf(confirm), owner.rawSessionId);
    if (getMemberEmail(getUserByName("Morgan")!.id)?.confirmedAt == null)
      throw new Error("owner address not confirmed");
  }
  if (
    opts.switchOn !== false &&
    opts.mail !== false &&
    opts.publicUrl !== false
  ) {
    const s = await setSwitch(srv, owner, true);
    if (s.status !== 200) throw new Error(`switch PUT: ${s.status}`);
  }
  sent.length = 0;
  return { srv, owner };
}

// A member who signed in before, with a confirmed address.
export async function confirmedMember(
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
  email: string,
): Promise<{ id: string; session: string }> {
  const m = await srv.seedMember(name);
  await setEmail(srv, owner, name, email);
  await acceptForm(srv, tokenOf(mailsTo(email, "confirm")[0]), m.rawSessionId);
  const id = getUserByName(name)!.id;
  if (getMemberEmail(id)?.confirmedAt == null)
    throw new Error(`${name} not confirmed`);
  sent.length = 0;
  return { id, session: m.rawSessionId };
}

// A member who never signed in, with an (unconfirmed) address.
export async function pendingMember(
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
  email: string,
): Promise<string> {
  const r = await api(srv, "/api/users", {
    method: "POST",
    session: owner.rawSessionId,
    body: { name, role: "member" },
  });
  if (r.status >= 300) throw new Error(`create ${name}: ${r.status}`);
  const id = getUserByName(name)!.id;
  if (!getUserByName(name)?.pendingSignIn) throw new Error("not pending");
  const s = await setEmail(srv, owner, name, email);
  if (s.status !== 200) throw new Error(`email ${name}: ${s.status}`);
  return id;
}

export function emailRowsOf(name: string) {
  return listInvites().filter((i) => i.username === name && i.kind === "email");
}
