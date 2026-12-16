// The owner's email invite (memberEmail.sendSignInLink, task c87cb819): an
// owner mails a member who never signed in the office address, and the
// member signs in on the wall with their email and the code. The mail
// carries no link and no token, and the route mints nothing.
//
// What this freezes:
//   - the invite mail's links, in every language, are the office address
//     only: no /i/ link; the invites list does not change;
//   - the invited member asks on the wall, types the code, is signed in, and
//     the address is confirmed;
//   - refused (409) while email sign-in is not live (switch off, mail gone,
//     no Public URL), for a member who signed in before and for a member
//     with no email; a failed send is 502; none of them leaves a row;
//   - an owner link bound to an address (minted by earlier versions) dies on
//     an address change and is neither accepted nor extended once stale.
//
// Seam: the email sign-in fixture (Public URL, captured mail, switch on).
// Zero LLM.

import { afterEach, describe, expect, it } from "bun:test";
import type { SeededIdentity, TestServer } from "./harness.ts";
import {
  INVITE_TTL_MS,
  listInvites,
  mintInvite,
  peekInvite,
  sessionCookieName,
} from "../auth.ts";
import {
  addressHash,
  getMemberEmail,
  setMemberEmail,
} from "../mail/member-emails.ts";
import { setMailTransportForTest } from "../mail/mail-send.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import { inThePast } from "./member-link.ts";
import {
  ORIGIN,
  acceptForm,
  api,
  code,
  confirmedMember,
  mailsTo,
  office,
  pendingMember,
  pendingOf,
  postCode,
  resetEmailFixture,
  sent,
  setEmail,
  setSwitch,
  wallAndWait,
  wallTokenOf,
} from "./email-sign-in-fixture.ts";

afterEach(resetEmailFixture);

const NEO = "neo4@unlisted.example";

function sendInvite(srv: TestServer, who: SeededIdentity, name: string) {
  return api(srv, `/api/users/${encodeURIComponent(name)}/email/sign-in-link`, {
    method: "POST",
    session: who.rawSessionId,
  });
}

// Every URL in a mail's text. A URL ends at a space or at punctuation that
// follows it in a sentence (ASCII or full-width).
const linksIn = (text: string) =>
  (text.match(/https?:\/\/[^\s,，、。;:)）]+/g) ?? []).map((l) =>
    l.replace(/[.]+$/, ""),
  );

const signsIn = (res: Response) =>
  res.headers
    .getSetCookie()
    .some((c) => c.startsWith(`${sessionCookieName()}=`) && !/=;/.test(c));

describe("the owner's email invite", () => {
  it("mails the office address and no /i/ link, in every language, and mints nothing", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", NEO);
    const before = listInvites();
    for (const { code: language } of SUPPORTED_LANGUAGES) {
      updateUserById(id, { language });
      sent.length = 0;
      const r = await sendInvite(srv, owner, "Neo");
      expect({ language, status: r.status }).toEqual({ language, status: 200 });
      expect(r.body).toEqual({ sentTo: NEO });
      const mails = mailsTo(NEO, "invite");
      expect(mails.length).toBe(1);
      expect(sent.length).toBe(1);
      const text = mails[0].text;
      expect({ language, links: linksIn(text) }).toEqual({
        language,
        links: [`${ORIGIN}/`],
      });
      expect(text).not.toContain("/i/");
      // It names the address to type on the sign-in page: the member's.
      expect({ language, names: text.includes(NEO) }).toEqual({
        language,
        names: true,
      });
    }
    expect(listInvites()).toEqual(before);
    expect(listInvites().some((i) => i.username === "Neo")).toBe(false);
  });

  it("the invited member asks on the wall, types the code, is signed in, and the address is confirmed", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", NEO);
    expect((await sendInvite(srv, owner, "Neo")).status).toBe(200);
    expect(getMemberEmail(id)?.confirmedAt ?? null).toBeNull();

    const res = await wallAndWait(srv, NEO);
    const token = wallTokenOf(mailsTo(NEO, "signIn")[0]);
    const signed = await postCode(srv, emailCodeOf(token), pendingOf(res));
    expect(signsIn(signed)).toBe(true);
    expect(getMemberEmail(id)?.confirmedAt).toEqual(expect.any(Number));
    expect(getUserByName("Neo")?.pendingSignIn).toBeFalsy();
  });

  it("is refused while email sign-in is not live: the switch off, then mail gone; nothing mailed or minted", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", NEO);
    sent.length = 0;
    // The enabling condition: live, it sends.
    expect((await sendInvite(srv, owner, "Neo")).status).toBe(200);
    sent.length = 0;

    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    const off = await sendInvite(srv, owner, "Neo");
    expect([off.status, code(off)]).toEqual([409, "email_sign_in_off"]);

    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    const del = await api(srv, "/api/mail-settings", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(del.status).toBeLessThan(300);
    const noMail = await sendInvite(srv, owner, "Neo");
    expect([noMail.status, code(noMail)]).toEqual([409, "email_sign_in_off"]);

    expect(sent).toEqual([]);
    expect(listInvites().some((i) => i.username === "Neo")).toBe(false);
  });

  it("is refused without a Public URL", async () => {
    const { srv, owner } = await office({ publicUrl: false });
    await pendingMember(srv, owner, "Neo", NEO);
    const r = await sendInvite(srv, owner, "Neo");
    expect([r.status, code(r)]).toEqual([409, "email_sign_in_off"]);
    expect(sent).toEqual([]);
  });

  it("refuses a member who signed in before and a member with no email; a failed send is 502 and leaves no row", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const pia = await sendInvite(srv, owner, "Pia");
    expect([pia.status, code(pia)]).toEqual([409, "already_signed_in"]);

    const made = await api(srv, "/api/users", {
      method: "POST",
      session: owner.rawSessionId,
      body: { name: "Bo", role: "member" },
    });
    expect(made.status).toBeLessThan(300);
    const bo = await sendInvite(srv, owner, "Bo");
    expect([bo.status, code(bo)]).toEqual([409, "no_email"]);

    await pendingMember(srv, owner, "Neo", NEO);
    const before = listInvites();
    setMailTransportForTest(async () => {
      throw new Error("smtp down");
    });
    const failed = await sendInvite(srv, owner, "Neo");
    expect([failed.status, code(failed)]).toEqual([502, "mail_failed"]);
    expect(listInvites()).toEqual(before);
  });
});

// Earlier versions of the invite route minted an owner link bound to the
// member's address. Such rows can still be on disk after an update.
describe("an owner link bound to an address", () => {
  async function boundLink(userId: string, address: string) {
    const m = await mintInvite({
      userId,
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      addressHash: addressHash(address),
      callerSessionIdHash: null,
    });
    if (!m.ok) throw new Error("mint");
    return m;
  }

  it("an address change through the route revokes it; a plain owner link survives it", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", NEO);
    const bound = await boundLink(id, NEO);
    expect("error" in peekInvite(bound.rawToken)).toBe(false);
    expect((await setEmail(srv, owner, "Neo", "neo@example.com")).status).toBe(
      200,
    );
    expect("error" in peekInvite(bound.rawToken)).toBe(true);
    expect(listInvites().some((i) => i.username === "Neo")).toBe(false);

    // A link made without an address is not bound to one.
    const plain = await mintInvite({
      userId: id,
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!plain.ok) throw new Error("mint");
    await setEmail(srv, owner, "Neo", "neo2@example.com");
    expect("error" in peekInvite(plain.rawToken)).toBe(false);
  });

  it("one whose address no longer matches is not accepted, and an expired one is not extended or offered for renewal", async () => {
    const { srv, owner } = await office();
    const id = await pendingMember(srv, owner, "Neo", NEO);
    const ivy = await pendingMember(srv, owner, "Ivy", "ivy@unlisted.example");
    const live = await boundLink(id, NEO);
    const expired = await inThePast(INVITE_TTL_MS + 60_000, () =>
      boundLink(ivy, "ivy@unlisted.example"),
    );
    // The control: before the move both links are good.
    expect("error" in peekInvite(live.rawToken)).toBe(false);
    const prefix = expired.invite.tokenPrefix;
    const extendable = () =>
      listInvites().find((i) => i.tokenPrefix === prefix)?.extendable === true;
    expect(extendable()).toBe(true);
    // Moved without the route's revoke, as a stale row on disk would be.
    setMemberEmail(id, "neo@example.com");
    setMemberEmail(ivy, "ivy2@unlisted.example");
    expect(extendable()).toBe(false);
    expect("error" in peekInvite(live.rawToken)).toBe(true);

    const res = await acceptForm(srv, live.rawToken);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(getUserByName("Neo")?.pendingSignIn).toBe(true);

    const ext = await api(srv, `/api/invites/${prefix}/extend`, {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect(ext.status).toBeGreaterThanOrEqual(400);
    const page = await srv.http(`/i/${expired.rawToken}`, {
      redirect: "manual",
    });
    expect(await page.text()).not.toContain('action="/auth/invite-renewal"');
  });
});
