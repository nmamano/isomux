// The confirm link's pages and the sign-in card's links (task 2ddbe310,
// sign-off changes of 68588658).
//
// What this freezes, over HTTP against the real routes:
//   - a link inside the sign-in card takes the card's text colour, not the
//     browser's link blue;
//   - a confirm link (member-email.ts) never shows invite wording: its tab
//     title, its expired / spent / no-longer-valid page and its wrong-member
//     page are its own, in the sign-in card, with the way back to the office
//     and never the renewal button; a refusal while the link still looks
//     live (a role change after the mail) is that page too, and signs no one
//     in (task ad870d94).
//
// Seam: startTestServer() through email-sign-in-fixture.ts. Zero LLM.

import { describe, it, expect, afterEach, setSystemTime } from "bun:test";
import type { TestServer } from "./harness.ts";
import { INVITE_TTL_MS, peekInvite } from "../auth.ts";
import { setMemberEmail } from "../mail/member-emails.ts";
import { getUserByName, setUserRole } from "../users.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import {
  MIN,
  resetEmailFixture,
  setEmail,
  tokenOf,
  mailsTo,
  acceptForm,
  postWall,
  wallPage,
  office,
  confirmedMember,
} from "./email-sign-in-fixture.ts";
import { submitLook } from "./preauth-buttons.ts";

afterEach(resetEmailFixture);

const en = translatorFor("en").t;

const styleOf = (html: string) => html.match(/<style>[\s\S]*?<\/style>/)?.[0];
const h1Of = (html: string) => html.match(/<h1>([\s\S]*?)<\/h1>/)?.[1];
const titleOf = (html: string) => html.match(/<title>([\s\S]*?)<\/title>/)?.[1];

// A pre-auth page in the sign-in page's frame: the wall's stylesheet, the
// backdrop, and a card. Returns what the card holds.
async function signInCard(srv: TestServer, html: string): Promise<string> {
  expect(styleOf(html)).toBe(styleOf(await wallPage(srv)));
  expect(html).toMatch(/<div class="login-bg" aria-hidden="true"><\/div>/);
  const card = html.match(/<main class="card">([\s\S]*?)<\/main>/);
  expect(card).not.toBeNull();
  return card![1];
}

// The declarations of every top-level rule (outside @media) whose selector
// list names `selector`.
function rulesFor(css: string, selector: string): string[] {
  const base = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, "");
  const out: string[] = [];
  for (const m of base.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(",")
      .map((s) => s.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) out.push(m[2]);
  }
  return out;
}

// A confirm link's tab title: the confirm page's, never the invite's.
function expectConfirmTitle(html: string) {
  const title = titleOf(html) ?? "";
  expect(title.endsWith(`- ${en("preAuth.confirmEmail.title")}`)).toBe(true);
  expect(title.endsWith(`- ${en("common.titleInvite")}`)).toBe(false);
}

// The page of a confirm link that can no longer confirm: status 410, the
// sign-in card with the reason and the way back to the office, the confirm
// title, nothing of the invite page and no renewal.
async function expectConfirmLinkError(
  srv: TestServer,
  res: Response,
  heading:
    | "preAuth.confirmLinkError.expired"
    | "preAuth.confirmLinkError.consumed"
    | "preAuth.confirmLinkError.notFound",
) {
  expect(res.status).toBe(410);
  const html = await res.text();
  const card = await signInCard(srv, html);
  expect(h1Of(card)).toBe(en(heading));
  expect(card).toContain(`<a href="/">${en("common.returnToOffice")}</a>`);
  expectConfirmTitle(html);
  expect(html).not.toContain(en("preAuth.inviteError.heading"));
  expect(html).not.toContain('action="/auth/invite-renewal"');
}

// Pia, a member who signed in before, with a live confirm link for a new
// address.
async function piaWithLink() {
  const o = await office();
  const pia = await confirmedMember(o.srv, o.owner, "Pia", "pia@example.com");
  await setEmail(o.srv, o.owner, "Pia", "pia2@example.com");
  const token = tokenOf(mailsTo("pia2@example.com", "confirm")[0]);
  expect(peekInvite(token)).toMatchObject({
    confirm: { address: "pia2@example.com" },
  });
  return { ...o, pia, token };
}

describe("the sign-in card's links", () => {
  it("take the card's text colour, not the browser's link colour", async () => {
    const { srv } = await office();
    const rules = rulesFor(styleOf(await wallPage(srv))!, ".card a");
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.some((d) => /(^|;)\s*color:\s*inherit\s*(;|$)/.test(d))).toBe(
      true,
    );
    // The code page's way back sits inside the card (task f483767d: the
    // wall's request lands there).
    const sent = await postWall(srv, "nobody@example.com");
    expect(sent.headers.get("location")).toBe("/auth/email-code");
    const page = await srv.http("/auth/email-code");
    const card = await signInCard(srv, await page.text());
    expect(card).toMatch(/<a href="\/">/);
  });
});

describe("the confirm link's pages", () => {
  it("the confirm page has the filled button, signed in or not; it and the done page carry the confirm title", async () => {
    const { srv, pia, token } = await piaWithLink();
    for (const rawSessionId of [undefined, pia.session]) {
      const page = await srv.http(`/i/${token}`, { rawSessionId });
      expect(page.status).toBe(200);
      const html = await page.text();
      expectConfirmTitle(html);
      expect(submitLook(html, "/auth/accept")).toBe("primary");
    }
    const done = await acceptForm(srv, token, pia.session);
    expect(done.status).toBe(200);
    expectConfirmTitle(await done.text());
  });

  it("an expired confirm link gets its own page on open and on submit", async () => {
    const { srv, pia, token } = await piaWithLink();
    setSystemTime(new Date(Date.now() + INVITE_TTL_MS + MIN));
    expect(peekInvite(token)).toEqual({ error: "expired", confirmLink: true });
    await expectConfirmLinkError(
      srv,
      await srv.http(`/i/${token}`),
      "preAuth.confirmLinkError.expired",
    );
    // Opened before it expired, submitted after, in the member's browser.
    await expectConfirmLinkError(
      srv,
      await acceptForm(srv, token, pia.session),
      "preAuth.confirmLinkError.expired",
    );
  });

  it("a spent confirm link gets its own page on open and on submit", async () => {
    const { srv, pia, token } = await piaWithLink();
    const done = await acceptForm(srv, token, pia.session);
    expect(done.status).toBe(200);
    expect(peekInvite(token)).toEqual({ error: "consumed", confirmLink: true });
    // Opened again, or submitted again, in a browser that is not signed in.
    await expectConfirmLinkError(
      srv,
      await srv.http(`/i/${token}`, { redirect: "manual" }),
      "preAuth.confirmLinkError.consumed",
    );
    await expectConfirmLinkError(
      srv,
      await acceptForm(srv, token),
      "preAuth.confirmLinkError.consumed",
    );
  });

  it("a confirm link for an address the member no longer holds gets its own page", async () => {
    const { srv, pia, token } = await piaWithLink();
    // The store changed under the live row (no route revoked it).
    const piaId = getUserByName("Pia")!.id;
    expect(setMemberEmail(piaId, "pia@other.example").ok).toBe(true);
    expect(peekInvite(token)).toEqual({
      error: "not_found",
      confirmLink: true,
    });
    await expectConfirmLinkError(
      srv,
      await srv.http(`/i/${token}`, { rawSessionId: pia.session }),
      "preAuth.confirmLinkError.notFound",
    );
    await expectConfirmLinkError(
      srv,
      await acceptForm(srv, token, pia.session),
      "preAuth.confirmLinkError.notFound",
    );
  });

  it("a signed-out browser whose sign-in the link refuses gets the confirm link's own page, and no session", async () => {
    const { srv, token } = await piaWithLink();
    // A role change after the mail: the page still offers the link, the
    // sign-in refuses it.
    expect(setUserRole("Pia", "owner")).toBe(true);
    expect(peekInvite(token)).toMatchObject({
      confirm: { address: "pia2@example.com" },
    });
    const res = await acceptForm(srv, token);
    expect(res.headers.get("set-cookie")).toBeNull();
    await expectConfirmLinkError(srv, res, "preAuth.confirmLinkError.notFound");
  });

  it("a browser signed in as another member gets the confirm link's own refusal", async () => {
    const { srv, token } = await piaWithLink();
    const ana = await srv.seedMember("Ana");
    for (const res of [
      await srv.http(`/i/${token}`, { rawSessionId: ana.rawSessionId }),
      await acceptForm(srv, token, ana.rawSessionId),
    ]) {
      expect(res.status).toBe(409);
      const html = await res.text();
      const card = await signInCard(srv, html);
      expect(h1Of(card)).toBe(en("preAuth.confirmEmail.conflictHeading"));
      expect(card).toContain(
        en("preAuth.confirmEmail.conflictBody", {
          current: "Ana",
          invitee: "Pia",
        }),
      );
      expect(card).toContain(`<a href="/">${en("common.returnToOffice")}</a>`);
      expectConfirmTitle(html);
      expect(html).not.toContain(en("preAuth.conflict.heading"));
    }
  });
});
