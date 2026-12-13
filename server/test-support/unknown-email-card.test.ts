// The owners' card for an email no member has (task 3be8a01f, part 4), end to
// end over HTTP with the real ask store.
//
// What this freezes:
//   - an address no member holds, confirmed or not, opens one P2 office
//     card per owner that rings nobody (no page on the wire, no Ack, no
//     pager entry); an address a member holds makes none;
//   - the address is on no ask wire and in no file outside the mail dir (not
//     in ask history), and only unknownEmailCards.get returns it, to the
//     owner the open card is for;
//   - one card per address in 30 days; at most 5 addresses carded in 24
//     hours, however many owners; a dropped address stores nothing; the
//     setting off or a stopped server writes nothing; a bad seen file opens
//     no card and is left as it is;
//   - a card closes when its owner dismisses it, when a member holds its
//     address, or when its side entry is 30 days old; the side entry goes
//     with the last card; boot drops what has no card;
//   - memberEmail.sendSignInLink mails a never-signed-in member a 3-day owner
//     link bound to the address: it confirms on accept, dies on an address
//     change, and a stale one is neither accepted nor extended;
//   - the HMAC key stays out of backups and moves; the seen file holds no
//     plain hash of the address.
//
// Seam: the email sign-in fixture (Public URL, captured mail, switch on), the
// unknown-email clock injected. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { createHash } from "crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import type { TestServer, SeededIdentity } from "./harness.ts";
import { INVITE_TTL_MS, listInvites, mintInvite, peekInvite } from "../auth.ts";
import {
  addressHash,
  getMemberEmail,
  setMemberEmail,
} from "../mail/member-emails.ts";
import { runEmailSignInJob } from "../mail/email-sign-in.ts";
import {
  noteUnknownEmail,
  UNKNOWN_EMAIL_CARDS_FILE,
  UNKNOWN_EMAIL_KEY_FILE,
  UNKNOWN_EMAIL_LIMITS,
  UNKNOWN_EMAILS_FILE,
  sweepUnknownEmails,
  _testSetUnknownEmailClock,
} from "../mail/unknown-email.ts";
import * as managers from "../office-managers.ts";
import { setMailTransportForTest } from "../mail/mail-send.ts";
import { BACKUP_EXCLUSIONS } from "../backup-exclusions.ts";
import { MOVE_BOUND_UNITS } from "../office-move-scope.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, setUserRole } from "../users.ts";
import { inThePast } from "./member-link.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import {
  sent,
  resetEmailFixture,
  api,
  code,
  setEmail,
  setSwitch,
  readSwitch,
  tokenOf,
  mailsTo,
  acceptForm,
  wallAndWait,
  office,
  confirmedMember,
  pendingMember,
} from "./email-sign-in-fixture.ts";

const STRANGER = "zq7stranger@unlisted.example";
const STRANGER_LOCAL = "zq7stranger";

let offset = 0;
afterEach(async () => {
  _testSetUnknownEmailClock(null);
  offset = 0;
  await resetEmailFixture();
});

// The unknown-email clock, `offset` ms from the real one.
function clock() {
  _testSetUnknownEmailClock(() => Date.now() + offset);
}

const unknown = (email: string) =>
  runEmailSignInJob(email, "Acme", "a".repeat(64), () => true);

async function openCards(
  srv: TestServer,
  who: SeededIdentity,
): Promise<AskMemberWire[]> {
  const r = await api(srv, "/api/asks", { session: who.rawSessionId });
  expect(r.status).toBe(200);
  return (r.body as unknown as AskMemberWire[]).filter(
    (a) => a.office?.feature === "unknown-email",
  );
}

function cardAddress(srv: TestServer, who: SeededIdentity, askId: string) {
  return api(srv, `/api/unknown-email-cards/${askId}`, {
    session: who.rawSessionId,
  });
}

function dismiss(srv: TestServer, who: SeededIdentity, askId: string) {
  return api(srv, `/api/asks/${askId}/dismiss`, {
    method: "POST",
    session: who.rawSessionId,
    body: {},
  });
}

async function closedOutcome(
  srv: TestServer,
  who: SeededIdentity,
  askId: string,
): Promise<unknown> {
  const r = await api(srv, `/api/asks/${askId}`, { session: who.rawSessionId });
  return (r.body as { closed?: { outcome?: unknown } }).closed?.outcome;
}

async function secondOwner(srv: TestServer): Promise<SeededIdentity> {
  const olga = await srv.seedMember("Olga");
  setUserRole("Olga", "owner");
  return { ...olga, role: "owner" };
}

function sendLink(srv: TestServer, who: SeededIdentity, name: string) {
  return api(srv, `/api/users/${encodeURIComponent(name)}/email/sign-in-link`, {
    method: "POST",
    session: who.rawSessionId,
  });
}

// Every file under the state root except the mail dir, recursively.
function filesOutsideMail(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (p === join(root, "mail")) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push(p);
    }
  };
  walk(root);
  return out;
}

function filesHolding(root: string, needle: string): string[] {
  return filesOutsideMail(root).filter((p) =>
    readFileSync(p).includes(Buffer.from(needle)),
  );
}

const sideStore = () =>
  existsSync(UNKNOWN_EMAIL_CARDS_FILE)
    ? readFileSync(UNKNOWN_EMAIL_CARDS_FILE, "utf8")
    : "";

describe("unknown email: the card", () => {
  it("opens one P2 card per owner from the wall; the address only behind the card route, for that owner", async () => {
    const { srv, owner } = await office();
    const olga = await secondOwner(srv);
    await wallAndWait(srv, STRANGER);
    expect(sent).toEqual([]);

    const mine = await openCards(srv, owner);
    const hers = await openCards(srv, olga);
    expect(mine.length).toBe(1);
    expect(hers.length).toBe(1);
    expect(mine[0].priority).toBe("P2");
    expect(mine[0].unknownEmailCard).toBe(true);
    for (const card of [...mine, ...hers])
      expect(JSON.stringify(card)).not.toContain(STRANGER_LOCAL);

    const got = await cardAddress(srv, owner, mine[0].id);
    expect(got.status).toBe(200);
    expect(got.body).toEqual({ address: STRANGER });
    // Another owner's card, and an ask that is no card: not found.
    expect((await cardAddress(srv, owner, hers[0].id)).status).toBe(404);
    expect((await cardAddress(srv, owner, "nope")).status).toBe(404);
  });

  it("makes none for an address a member holds, unconfirmed after a sign-in, and writes nothing", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Pia");
    expect((await setEmail(srv, owner, "Pia", "pia@example.com")).status).toBe(
      200,
    );
    sent.length = 0;
    await unknown("pia@example.com");
    expect(await openCards(srv, owner)).toEqual([]);
    expect(sent).toEqual([]);
    expect(existsSync(UNKNOWN_EMAILS_FILE)).toBe(false);
    expect(existsSync(UNKNOWN_EMAIL_CARDS_FILE)).toBe(false);
    // The control: an address nobody holds makes one.
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
  });

  it("the address is in no file outside the mail dir, after the card and after Dismiss, and on no agent read", async () => {
    const { srv, owner } = await office();
    const ownerId = getUserByName(owner.username)!.id;
    const [room] = srv.agentManager.getRooms();
    const agent = await srv.agentManager.spawn(
      "Helper",
      srv.workDir,
      "default",
      undefined,
      undefined,
      room.id,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      ownerId,
    );
    if (!agent) throw new Error("spawn failed");
    const bearer = { Authorization: `Bearer ${getAgentTokenRaw(agent.id)!}` };

    await unknown(STRANGER);
    const [card] = await openCards(srv, owner);
    expect(card).toBeDefined();
    // The address is on disk in the mail dir (the case is live).
    expect(sideStore()).toContain(STRANGER);
    expect(filesHolding(srv.stateRoot, STRANGER_LOCAL)).toEqual([]);

    for (const path of [
      "/api/asks",
      "/api/asks/others",
      `/api/asks/${card.id}`,
      `/api/agents/${agent.id}/asks`,
    ]) {
      const res = await srv.http(path, { headers: bearer });
      expect(await res.text()).not.toContain(STRANGER_LOCAL);
    }
    const agentRead = await srv.http(`/api/unknown-email-cards/${card.id}`, {
      headers: bearer,
    });
    expect(agentRead.status).toBe(403);
    expect(await agentRead.text()).not.toContain(STRANGER_LOCAL);

    expect((await dismiss(srv, owner, card.id)).status).toBeLessThan(300);
    expect(await closedOutcome(srv, owner, card.id)).toBeDefined();
    expect(filesHolding(srv.stateRoot, STRANGER_LOCAL)).toEqual([]);
    // Dismiss deleted it.
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
    expect((await cardAddress(srv, owner, card.id)).status).toBe(404);
  });
});

// Task 1251e31d (Nil at sign-off: "no paging, just normal ask"): the card
// is a page that rings nobody (asks.ts ringsNobody). It keeps the page key the
// card key lives in, and nothing treats it as a page: no alarm on the wire,
// no recipients to send to, no page id, no Ack, no pager entry. A WhatsApp
// page on the same owner is the control: it still rings and is listed.
describe("unknown email: the card rings nobody", () => {
  const storedAsk = (srv: TestServer, id: string) =>
    (
      JSON.parse(readFileSync(join(srv.stateRoot, "asks.json"), "utf8")) as {
        id: string;
        page?: { key?: string; pageId?: string; delivery?: object };
      }[]
    ).find((e) => e.id === id);

  it("has no alarm on the wire and is stored as a page with its key, no recipients and no page id", async () => {
    const { srv, owner } = await office();
    const olga = await secondOwner(srv);
    await wallAndWait(srv, STRANGER);
    const cards = [
      ...(await openCards(srv, owner)),
      ...(await openCards(srv, olga)),
    ];
    expect(cards.length).toBe(2);
    for (const card of cards) {
      expect(card.unknownEmailCard).toBe(true);
      expect(Object.keys(card).includes("page")).toBe(false);
      const entry = storedAsk(srv, card.id);
      expect(typeof entry?.page?.key).toBe("string");
      expect(Object.keys(entry?.page?.delivery ?? { x: 1 }).length).toBe(0);
      expect(entry?.page?.pageId).toBeUndefined();
    }
    // The card key is still read from the page key: the card route finds
    // the address.
    expect((await cardAddress(srv, owner, cards[0].id)).body).toEqual({
      address: STRANGER,
    });
  });

  it("is no page: Ack is 409 not_paged and the pager lists it neither open nor closed", async () => {
    const { srv, owner } = await office();
    const ownerId = getUserByName(owner.username)!.id;
    await wallAndWait(srv, STRANGER);
    const [card] = await openCards(srv, owner);
    expect(card).toBeDefined();
    const waKey = `whatsapp:${ownerId}:dead`;
    managers.officePagers.whatsapp.raise(
      ownerId,
      waKey,
      "WhatsApp stopped",
      "The bridge exited.",
    );
    try {
      const wa = (
        (await api(srv, "/api/asks", { session: owner.rawSessionId }))
          .body as unknown as AskMemberWire[]
      ).find((a) => a.office?.feature === "whatsapp");
      expect(wa?.page?.state).toBe("ringing");

      const acked = await api(srv, `/api/asks/${card.id}/ack`, {
        method: "POST",
        session: owner.rawSessionId,
      });
      expect([acked.status, code(acked)]).toEqual([409, "not_paged"]);

      const pagerIds = async (q: string) => {
        const r = await api(srv, `/api/pager${q}`, {
          session: owner.rawSessionId,
        });
        expect(r.status).toBe(200);
        return (r.body as unknown as { askId?: string }[]).map((e) => e.askId);
      };
      expect(await pagerIds("?state=all")).toEqual([wa!.id]);

      expect((await dismiss(srv, owner, card.id)).status).toBeLessThan(300);
      expect(await closedOutcome(srv, owner, card.id)).toBeDefined();
      expect(await pagerIds("?state=all")).toEqual([wa!.id]);
    } finally {
      managers.officePagers.whatsapp.close(ownerId, waKey);
    }
  });
});

describe("unknown email: limits and what is stored", () => {
  it("one card per address in 30 days, then again", async () => {
    const { srv, owner } = await office();
    clock();
    await unknown(STRANGER);
    const [card] = await openCards(srv, owner);
    await dismiss(srv, owner, card.id);
    offset = UNKNOWN_EMAIL_LIMITS.perAddressMs - 60_000;
    await unknown(STRANGER);
    expect(await openCards(srv, owner)).toEqual([]);
    offset = UNKNOWN_EMAIL_LIMITS.perAddressMs + 60_000;
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
  });

  it("5 addresses a day however many owners; a repeat takes no slot; a dropped address stores nothing and cards the next day", async () => {
    expect(UNKNOWN_EMAIL_LIMITS.cardsPerDay).toBe(5);
    const { srv, owner } = await office();
    const olga = await secondOwner(srv);
    clock();
    await unknown("a@unlisted.example");
    await unknown("a@unlisted.example");
    await unknown("a@unlisted.example");
    for (const l of ["b", "c", "d", "e"])
      await unknown(`${l}@unlisted.example`);
    expect((await openCards(srv, owner)).length).toBe(5);
    expect((await openCards(srv, olga)).length).toBe(5);

    await unknown("f@unlisted.example");
    expect((await openCards(srv, owner)).length).toBe(5);
    expect(sideStore()).not.toContain("f@unlisted.example");

    offset = UNKNOWN_EMAIL_LIMITS.dayMs + 60_000;
    await unknown("f@unlisted.example");
    expect((await openCards(srv, owner)).length).toBe(6);
  });

  it("the setting off writes nothing and keeps open cards; it is stored and needs no precondition", async () => {
    const { srv, owner } = await office();
    expect((await readSwitch(srv, owner)).body.notifyUnknown).toBe(true);
    await unknown("first@unlisted.example");
    expect((await openCards(srv, owner)).length).toBe(1);

    // Off with the switch off too: no precondition, and `enabled` stays.
    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    const off = await api(srv, "/api/email-sign-in", {
      method: "PUT",
      session: owner.rawSessionId,
      body: { notifyUnknown: false },
    });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ enabled: false, notifyUnknown: false });
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    expect((await readSwitch(srv, owner)).body).toMatchObject({
      enabled: true,
      notifyUnknown: false,
    });

    const seen = readFileSync(UNKNOWN_EMAILS_FILE);
    const side = sideStore();
    await unknown(STRANGER);
    expect(readFileSync(UNKNOWN_EMAILS_FILE).equals(seen)).toBe(true);
    expect(sideStore()).toBe(side);
    // The open card stays.
    expect((await openCards(srv, owner)).length).toBe(1);

    const restarted = await srv.restart();
    expect((await readSwitch(restarted, owner)).body.notifyUnknown).toBe(false);
  });

  it("the switch off: no card, nothing written", async () => {
    const { srv, owner } = await office();
    expect((await setSwitch(srv, owner, false)).status).toBe(200);
    await unknown(STRANGER);
    expect(await openCards(srv, owner)).toEqual([]);
    expect(existsSync(UNKNOWN_EMAILS_FILE)).toBe(false);
    // The control: back on, the same address makes a card.
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
  });

  it("a stopped server's job writes nothing", async () => {
    const { srv, owner } = await office();
    noteUnknownEmail(STRANGER, () => false);
    expect(await openCards(srv, owner)).toEqual([]);
    expect(existsSync(UNKNOWN_EMAILS_FILE)).toBe(false);
    expect(existsSync(UNKNOWN_EMAIL_CARDS_FILE)).toBe(false);
    noteUnknownEmail(STRANGER, () => true);
    expect((await openCards(srv, owner)).length).toBe(1);
  });

  it("a bad seen file opens no card and is left as it is", async () => {
    const { srv, owner } = await office();
    await unknown("first@unlisted.example");
    expect((await openCards(srv, owner)).length).toBe(1);
    writeFileSync(UNKNOWN_EMAILS_FILE, "{not json", { mode: 0o600 });
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
    expect(readFileSync(UNKNOWN_EMAILS_FILE, "utf8")).toBe("{not json");
  });

  it("files are 0600; the seen file holds neither the address nor its plain sha256", async () => {
    await office();
    await unknown(STRANGER);
    for (const f of [
      UNKNOWN_EMAILS_FILE,
      UNKNOWN_EMAIL_CARDS_FILE,
      UNKNOWN_EMAIL_KEY_FILE,
    ])
      expect(statSync(f).mode & 0o777).toBe(0o600);
    const seen = readFileSync(UNKNOWN_EMAILS_FILE, "utf8");
    expect(seen).not.toContain(STRANGER_LOCAL);
    expect(seen).not.toContain(
      createHash("sha256").update(STRANGER).digest("hex"),
    );
  });

  it("the HMAC key is out of backups and moves; the seen file and the side store are not", () => {
    const root = "/S";
    const excluded = BACKUP_EXCLUSIONS.flatMap((e) => e.archivePatterns(root));
    const keyRule = BACKUP_EXCLUSIONS.find((e) => e.id === "unknown-email-key");
    expect(keyRule?.archivePatterns(root)).toContain(
      `${root}/mail/unknown-email-key`,
    );
    expect(excluded).not.toContain(`${root}/mail/unknown-emails.json`);
    expect(excluded).not.toContain(`${root}/mail/unknown-email-cards.json`);
    expect(MOVE_BOUND_UNITS as readonly string[]).toContain(
      "unknown-email-key",
    );
  });
});

describe("unknown email: when a card closes", () => {
  it("Dismiss closes only that owner's card; the side entry goes with the last one", async () => {
    const { srv, owner } = await office();
    const olga = await secondOwner(srv);
    await unknown(STRANGER);
    const [mine] = await openCards(srv, owner);
    const [hers] = await openCards(srv, olga);
    await dismiss(srv, owner, mine.id);
    expect(await openCards(srv, owner)).toEqual([]);
    expect((await cardAddress(srv, owner, mine.id)).status).toBe(404);
    expect((await cardAddress(srv, olga, hers.id)).body).toEqual({
      address: STRANGER,
    });
    await dismiss(srv, olga, hers.id);
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
  });

  it("a member given the address by hand closes every card", async () => {
    const { srv, owner } = await office();
    const olga = await secondOwner(srv);
    await unknown(STRANGER);
    const [mine] = await openCards(srv, owner);
    await pendingMember(srv, owner, "Neo", STRANGER);
    expect(await openCards(srv, owner)).toEqual([]);
    expect(await openCards(srv, olga)).toEqual([]);
    expect(await closedOutcome(srv, owner, mine.id)).toBeDefined();
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
  });

  it("a side entry 30 days old closes its cards", async () => {
    const { srv, owner } = await office();
    clock();
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
    offset = UNKNOWN_EMAIL_LIMITS.cardLifetimeMs - 60_000;
    await pendingMember(srv, owner, "Ana", "ana@example.com");
    expect((await openCards(srv, owner)).length).toBe(1);
    offset = UNKNOWN_EMAIL_LIMITS.cardLifetimeMs + 60_000;
    await pendingMember(srv, owner, "Ben", "ben@example.com");
    expect(await openCards(srv, owner)).toEqual([]);
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
  });

  it("the minute sweep deletes a 30-day-old address and old seen hashes with no other trigger", async () => {
    const { srv, owner } = await office();
    // No seen file yet: the sweep makes none.
    sweepUnknownEmails(managers.askStore);
    expect(existsSync(UNKNOWN_EMAILS_FILE)).toBe(false);
    clock();
    await unknown(STRANGER);
    const seenNow = () =>
      JSON.parse(readFileSync(UNKNOWN_EMAILS_FILE, "utf8")) as {
        seen: Record<string, number>;
        carded: number[];
      };
    expect(Object.keys(seenNow().seen).length).toBe(1);
    expect(seenNow().carded.length).toBe(1);

    // A day later the card time goes; the hash and the card stay.
    offset = UNKNOWN_EMAIL_LIMITS.dayMs + 60_000;
    sweepUnknownEmails(managers.askStore);
    expect(seenNow().carded).toEqual([]);
    expect(Object.keys(seenNow().seen).length).toBe(1);
    expect((await openCards(srv, owner)).length).toBe(1);

    offset = UNKNOWN_EMAIL_LIMITS.cardLifetimeMs + 60_000;
    sweepUnknownEmails(managers.askStore);
    expect(await openCards(srv, owner)).toEqual([]);
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
    expect(seenNow().seen).toEqual({});

    // An unreadable seen file stays as it is.
    writeFileSync(UNKNOWN_EMAILS_FILE, "{not json", { mode: 0o600 });
    sweepUnknownEmails(managers.askStore);
    expect(readFileSync(UNKNOWN_EMAILS_FILE, "utf8")).toBe("{not json");
  });

  it("at boot, a card without its side entry closes, and a side entry without a card goes", async () => {
    const { srv, owner } = await office();
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
    rmSync(UNKNOWN_EMAIL_CARDS_FILE);
    let next = await srv.restart();
    expect(await openCards(next, owner)).toEqual([]);

    writeFileSync(
      UNKNOWN_EMAIL_CARDS_FILE,
      JSON.stringify({ orphan1: { address: STRANGER, at: Date.now() } }),
      { mode: 0o600 },
    );
    next = await next.restart();
    expect(sideStore()).not.toContain(STRANGER_LOCAL);
  });
});

describe("unknown email: Create member mails a sign-in link", () => {
  it("mails a 3-day owner link to the address; it signs in and confirms; the cards are closed", async () => {
    const { srv, owner } = await office();
    await unknown(STRANGER);
    expect((await openCards(srv, owner)).length).toBe(1);
    const id = await pendingMember(srv, owner, "Neo", STRANGER);
    sent.length = 0;
    const r = await sendLink(srv, owner, "Neo");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ sentTo: STRANGER });
    const mails = mailsTo(STRANGER, "invite");
    expect(mails.length).toBe(1);
    expect(sent.length).toBe(1);
    const token = tokenOf(mails[0]);
    const row = listInvites().find((i) => i.username === "Neo");
    expect(row?.kind).toBe("owner");
    expect(row!.expiresAt - row!.createdAt).toBe(INVITE_TTL_MS);
    expect(row?.createdBy).toBe("Morgan");
    expect(await openCards(srv, owner)).toEqual([]);

    const res = await acceptForm(srv, token);
    expect(res.headers.get("set-cookie")).toBeTruthy();
    expect(getMemberEmail(id)?.confirmedAt).toEqual(expect.any(Number));
    expect(getUserByName("Neo")?.pendingSignIn).toBeFalsy();
  });

  it("an address change kills the mailed link; a plain owner link survives it", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", STRANGER);
    sent.length = 0;
    expect((await sendLink(srv, owner, "Neo")).status).toBe(200);
    const token = tokenOf(mailsTo(STRANGER, "invite")[0]);
    await setEmail(srv, owner, "Neo", "neo@example.com");
    expect("error" in peekInvite(token)).toBe(true);
    expect(listInvites().some((i) => i.username === "Neo")).toBe(false);

    // A link made without an address is not bound to one.
    const neo = getUserByName("Neo")!;
    const plain = await mintInvite({
      userId: neo.id,
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!plain.ok) throw new Error("mint");
    await setEmail(srv, owner, "Neo", "neo2@example.com");
    expect("error" in peekInvite(plain.rawToken)).toBe(false);
  });

  it("a link whose address no longer matches is not accepted, and an expired one is not extended or offered for renewal", async () => {
    const { srv, owner } = await office();
    // Two members: a new owner link replaces the member's earlier one.
    const id = await pendingMember(srv, owner, "Neo", STRANGER);
    const ivy = await pendingMember(srv, owner, "Ivy", "ivy@unlisted.example");
    const live = await mintInvite({
      userId: id,
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      addressHash: addressHash(STRANGER),
      callerSessionIdHash: null,
    });
    if (!live.ok) throw new Error("mint");
    const expired = await inThePast(INVITE_TTL_MS + 60_000, async () => {
      const m = await mintInvite({
        userId: ivy,
        createdBy: "Morgan",
        kind: "owner",
        ttlMs: INVITE_TTL_MS,
        addressHash: addressHash("ivy@unlisted.example"),
        callerSessionIdHash: null,
      });
      if (!m.ok) throw new Error("mint");
      return m;
    });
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

  it("refuses a member who signed in before, a member with no email, no mail and no Public URL; a failed send is 502", async () => {
    const { srv, owner } = await office();
    await confirmedMember(srv, owner, "Pia", "pia@example.com");
    const pia = await sendLink(srv, owner, "Pia");
    expect(pia.status).toBe(409);
    expect(code(pia)).toBe("already_signed_in");

    const made = await api(srv, "/api/users", {
      method: "POST",
      session: owner.rawSessionId,
      body: { name: "Bo", role: "member" },
    });
    expect(made.status).toBeLessThan(300);
    const bo = await sendLink(srv, owner, "Bo");
    expect(bo.status).toBe(409);
    expect(code(bo)).toBe("no_email");

    await pendingMember(srv, owner, "Neo", STRANGER);
    setMailTransportForTest(async () => {
      throw new Error("smtp down");
    });
    const failed = await sendLink(srv, owner, "Neo");
    expect(failed.status).toBe(502);
    expect(code(failed)).toBe("mail_failed");
    // Nobody got the link: it is taken back, so the member's own sign-in
    // link button shows again.
    expect(listInvites().some((i) => i.username === "Neo")).toBe(false);

    expect(
      (
        await api(srv, "/api/mail-settings", {
          method: "DELETE",
          session: owner.rawSessionId,
        })
      ).status,
    ).toBeLessThan(300);
    const noMail = await sendLink(srv, owner, "Neo");
    expect(noMail.status).toBe(409);
    expect(code(noMail)).toBe("mail_not_set_up");
  });

  it("refuses without a Public URL", async () => {
    const { srv, owner } = await office({ publicUrl: false });
    await pendingMember(srv, owner, "Neo", STRANGER);
    const r = await sendLink(srv, owner, "Neo");
    expect(r.status).toBe(409);
    expect(code(r)).toBe("public_url_needed");
    expect(sent).toEqual([]);
  });
});
