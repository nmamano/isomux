// Company sign-in, the mark "Signs in without a company account" (task ab6183d8,
// part 4): an owner gives it to a guest and takes it away, over the real routes
// and in the real office.
//
// What this freezes:
//   - the mark opens links and codes, takes the company account away, and nobody
//     asks the provider about the member any more;
//   - it covers a refusal and does not end it: an owner who marked the wrong
//     member, and takes the mark back, lets nobody in;
//   - what the refusal ended stays ended, whatever comes after it;
//   - a mark that could not be saved is none.
//
// "Only company accounts" is in company-sign-in-only-company.test.ts, the mark by
// the admin socket in company-sign-in-pause.test.ts. The rules with every order
// of the steps are searched in formal/company-sign-in. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { officeAuditStore } from "../audit-store.ts";
import { hashOf } from "../auth.ts";
import { endRefused } from "../auth/refusal.ts";
import { mutate } from "../auth/state.ts";
import {
  companyStanding,
  refuseCompanyAccount,
} from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import type { CompanyPausedMemberWire } from "../../shared/contract-shapes.ts";
import {
  accept,
  account,
  adminLink,
  api,
  code,
  fx,
  heldTokens,
  idOf,
  later,
  officePath,
  putEnabled,
  settings,
  signedIn,
  storedFiles,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  block,
  cards,
  comes,
  connected,
  openOffice,
  type Office,
  person,
  resetNewPeople,
} from "./new-people-fixture.ts";

const HOUR = 60;
const LINKS = "company-sign-in/links.json";
const TOKENS = "company-sign-in/refresh-tokens.json";
beforeAll(warmUp, 30_000);
afterEach(resetNewPeople);

const standing = (name: string) => companyStanding(idOf(name));
async function mark(
  o: Pick<Office, "srv" | "session">,
  name: string,
  on = true,
): Promise<[number, unknown]> {
  const r = await api(
    o.srv,
    `/api/users/${encodeURIComponent(name)}/company-account/mark`,
    { method: on ? "PUT" : "DELETE", session: o.session },
  );
  return [r.status, code(r)];
}
const DONE: [number, unknown] = [204, undefined];
const restarted = async (o: Office): Promise<Office> => {
  const srv = (fx.server = await o.srv.restart());
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return { ...o, srv };
};
// The token of a link that an owner makes for the member.
async function link(o: Office, name: string): Promise<string> {
  const r = await api(o.srv, "/api/invites", {
    method: "POST",
    session: o.session,
    body: { userId: idOf(name) },
  });
  expect(r.status).toBeLessThan(300);
  return officePath(r.body.url as string)!.slice("/i/".length);
}
// A new session of the member by such a link.
const enters = async (o: Office, name: string): Promise<string> => {
  const b = await accept(o.srv, await link(o, name));
  expect(b.user()).toBe(name);
  return b.session;
};
async function paused(o: Office): Promise<CompanyPausedMemberWire[]> {
  const r = await api(o.srv, "/api/company-sign-in/paused", {
    session: o.session,
  });
  expect(r.status).toBe(200);
  return (r.body as unknown as { members: CompanyPausedMemberWire[] }).members;
}
const markOf = async (o: Office, name: string) =>
  (await account(o.srv, o.session, name)).marked;
const isRefused = async (o: Office, name: string) =>
  (await account(o.srv, o.session, name)).refused;
// The lines of the audit log: who, and about whom.
const clicks = (operation: string) =>
  officeAuditStore()
    .list({ operation, limit: 10 })
    .items.map((e) => [e.actor.kind, e.targets]);
// The provider ended Anna's tokens: she is refused.
async function refuse(o: Office): Promise<void> {
  o.p.endRefreshTokensOf("anna");
  await turnAfter(16);
  expect(standing("Anna")).toBe("refused");
}

describe("the mark", () => {
  it("takes the account away, opens links, and nobody asks the provider any more", async () => {
    const o = await openOffice();
    const anna = await connected(o, "Anna");
    expect(await account(o.srv, o.session, "Anna")).toMatchObject({
      connected: true,
      marked: null,
      linksOff: true,
    });
    expect(await mark(o, "Anna")).toEqual(DONE);
    const now = await restarted(o);
    for (const session of [now.session, anna])
      expect(await account(now.srv, session, "Anna")).toMatchObject({
        connected: false,
        email: null,
        marked: { refused: false },
        linksOff: false,
      });
    expect((await settings(now.srv, now.owner)).marked).toEqual([
      { username: "Anna", owner: false, refused: false },
    ]);
    expect(heldTokens(now.srv, now.p, "anna")).toEqual([]);
    // Nor her address there.
    for (const { path, text } of storedFiles(now.srv))
      expect([path, text.includes("anna@acme.example")]).toEqual([path, false]);
    now.p.requests.length = 0;
    await turnAfter(30 * HOUR);
    expect(now.p.requests).toEqual([]);
    // Her session goes on, and she can make one more.
    expect(signedIn(anna)).toBe("Anna");
    await enters(now, "Anna");
    expect(clicks("companyAccount.mark")).toEqual([["member", ["Anna"]]]);
  });

  it("taken away leaves a member without an account, and goes with a Connect", async () => {
    const o = await openOffice();
    const anna = await connected(o, "Anna");
    await mark(o, "Anna");
    expect(await mark(o, "Anna", false)).toEqual(DONE);
    expect(await account(o.srv, o.session, "Anna")).toMatchObject({
      connected: false,
      marked: null,
      linksOff: false,
    });
    expect((await settings(o.srv, o.owner)).marked).toEqual([]);
    expect(signedIn(anna)).toBe("Anna");
    expect(clicks("companyAccount.unmark")).toEqual([["member", ["Anna"]]]);
    // A Connect ends the mark too.
    await mark(o, "Anna");
    await connected(o, "Anna");
    expect(await account(o.srv, o.session, "Anna")).toMatchObject({
      connected: true,
      marked: null,
      linksOff: true,
    });
  });

  it("is for an owner too, also for the caller, and the list is by name", async () => {
    const o = await openOffice();
    await o.srv.seedMember("Zoe");
    await o.srv.seedMember("Bo");
    for (const name of ["Zoe", "Morgan", "Bo"])
      expect(await mark(o, name)).toEqual(DONE);
    const line = (username: string, owner = false) => ({
      username,
      owner,
      refused: false,
    });
    expect((await settings(o.srv, o.owner)).marked).toEqual([
      line("Bo"),
      line("Morgan", true),
      line("Zoe"),
    ]);
    expect(signedIn(o.session)).toBe("Morgan");
    // Of the members in the office only.
    await api(o.srv, "/api/users/Zoe", {
      method: "DELETE",
      session: o.session,
    });
    expect((await settings(o.srv, o.owner)).marked).toEqual([
      line("Bo"),
      line("Morgan", true),
    ]);
  });

  it("a second click changes nothing, and nobody is no member", async () => {
    const o = await openOffice();
    await connected(o, "Anna");
    // Nothing to take away.
    let before = storedFiles(o.srv);
    expect(await mark(o, "Anna", false)).toEqual(DONE);
    expect(storedFiles(o.srv)).toEqual(before);
    expect((await account(o.srv, o.session, "Anna")).connected).toBe(true);
    await mark(o, "Anna");
    before = storedFiles(o.srv);
    later(5);
    expect(await mark(o, "Anna")).toEqual(DONE);
    expect(storedFiles(o.srv)).toEqual(before);
    for (const on of [true, false])
      expect((await mark(o, "Nobody", on))[0]).toBe(404);
  });

  it("ends a hold", async () => {
    const o = await openOffice();
    const anna = await connected(o, "Anna");
    o.p.faults = { down: "all" };
    await turnAfter(25 * HOUR);
    expect([standing("Anna"), signedIn(anna)]).toEqual(["hold", null]);
    // An outage is no refusal.
    expect(await account(o.srv, o.session, "Anna")).toMatchObject({
      linksOff: true,
      refused: false,
    });
    expect(await mark(o, "Anna")).toEqual(DONE);
    expect([standing("Anna"), signedIn(anna)]).toEqual(["open", "Anna"]);
    expect((await account(o.srv, o.session, "Anna")).linksOff).toBe(false);
  });
});

describe("the mark on a refused member", () => {
  it.each(["an owner", "a link of the admin socket"])(
    "by %s: taken away, the refusal is back, and nothing that it ended",
    async (by) => {
      const first = await openOffice();
      const old = await connected(first, "Anna");
      await refuse(first);
      expect(await isRefused(first, "Anna")).toBe(true);
      const [line] = await paused(first);
      expect(line).toMatchObject({ username: "Anna", cause: "provider" });
      const [card] = await cards(first.srv, first.session);
      await api(first.srv, `/api/asks/${card.id}/dismiss`, {
        method: "POST",
        session: first.session,
        body: {},
      });

      if (by === "an owner") expect(await mark(first, "Anna")).toEqual(DONE);
      else await accept(first.srv, await adminLink("Anna"));
      const o = await restarted(first);
      expect(standing("Anna")).toBe("open");
      expect(await markOf(o, "Anna")).toEqual({ refused: true });
      expect(await isRefused(o, "Anna")).toBe(false);
      expect((await settings(o.srv, o.owner)).marked).toEqual([
        { username: "Anna", owner: false, refused: true },
      ]);
      expect(await paused(o)).toEqual([]);
      expect(signedIn(old)).toBeNull();
      const session = await enters(o, "Anna");
      const unused = await link(o, "Anna");
      // A turn of the check leaves her in.
      await turnAfter(16);
      expect(signedIn(session)).toBe("Anna");

      expect(await mark(o, "Anna", false)).toEqual(DONE);
      expect([standing("Anna"), signedIn(session)]).toEqual(["refused", null]);
      // The click itself ended it, with no turn of the check.
      const kept = readFileSync(join(o.srv.stateRoot, "sessions.json"), "utf8");
      expect(kept).toContain(hashOf(o.session));
      expect(kept).not.toContain(hashOf(session));
      expect(await markOf(o, "Anna")).toBeNull();
      // Also without an account, as she is now.
      expect(await isRefused(o, "Anna")).toBe(true);
      expect(await paused(o)).toEqual([line]);
      // The owners know of it: no second card.
      await companyCheckTurn();
      expect(await cards(o.srv, o.session)).toEqual([]);

      const last = await restarted(o);
      expect(standing("Anna")).toBe("refused");
      // Marked again, she comes in anew, and not by what was open before.
      expect(await mark(last, "Anna")).toEqual(DONE);
      expect([signedIn(old), signedIn(session)]).toEqual([null, null]);
      expect((await accept(last.srv, unused)).user()).toBeNull();
    },
  );

  it("covers it with the switch off too", async () => {
    const o = await openOffice();
    await connected(o, "Anna");
    await refuse(o);
    expect((await putEnabled(o.srv, o.owner, false)).status).toBe(200);
    expect(standing("Anna")).toBe("refused");
    expect(await mark(o, "Anna")).toEqual(DONE);
    const session = await enters(o, "Anna");
    expect(await mark(o, "Anna", false)).toEqual(DONE);
    expect([standing("Anna"), signedIn(session)]).toEqual(["refused", null]);
  });

  it("a sign-in with an account ends both", async () => {
    const o = await openOffice();
    const session = await connected(o, "Anna");
    await refuse(o);
    await mark(o, "Anna");
    const again = await enters(o, "Anna");
    o.p.person = person("Anna");
    await connected(o, "Anna");
    await mark(o, "Anna");
    expect(await markOf(o, "Anna")).toEqual({ refused: false });
    expect(await mark(o, "Anna", false)).toEqual(DONE);
    expect([standing("Anna"), signedIn(again), signedIn(session)]).toEqual([
      "open",
      "Anna",
      null,
    ]);
  });
});

describe("a write that fails", () => {
  it("gives no mark, and takes none away", async () => {
    const o = await openOffice();
    await connected(o, "Anna");
    await o.srv.seedMember("Bo");
    await mark(o, "Bo");
    const before = await settings(o.srv, o.owner);
    const end = block(o.srv, LINKS);
    expect(await mark(o, "Anna")).toEqual([500, "not_saved"]);
    expect(await mark(o, "Bo", false)).toEqual([500, "not_saved"]);
    const same = async (at: Office) => {
      expect(await account(at.srv, at.session, "Anna")).toMatchObject({
        connected: true,
        marked: null,
      });
      expect(heldTokens(at.srv, at.p, "anna")).toHaveLength(1);
      expect((await settings(at.srv, at.owner)).marked).toEqual(before.marked);
    };
    await same(o);
    end();
    // Nor later.
    await companyCheckTurn();
    await same(await restarted(o));
  });

  it.each([LINKS, "sessions.json"])(
    "opens no refused member: %s",
    async (file) => {
      const o = await openOffice();
      const old = await connected(o, "Anna");
      // The refusal could not write what it ended.
      const end = block(o.srv, file);
      await refuse(o);
      expect(await mark(o, "Anna")).toEqual([500, "not_saved"]);
      expect([standing("Anna"), await markOf(o, "Anna")]).toEqual([
        "refused",
        null,
      ]);
      end();
      expect(await mark(o, "Anna")).toEqual(DONE);
      await restarted(o);
      expect([standing("Anna"), signedIn(old)]).toEqual(["open", null]);
    },
  );

  it("of the refresh token alone is no failure: it goes later", async () => {
    const o = await openOffice();
    await connected(o, "Anna");
    const end = block(o.srv, TOKENS);
    expect(await mark(o, "Anna")).toEqual(DONE);
    expect(await markOf(o, "Anna")).toEqual({ refused: false });
    end();
    await companyCheckTurn();
    expect(heldTokens(o.srv, o.p, "anna")).toEqual([]);
  });
});

// The person can come back with the account that they had.
it("a guest who signs in at the provider is nobody that the office knows", async () => {
  const o = await openOffice();
  const anna = person("Anna");
  await connected(o, "Anna", anna);
  await mark(o, "Anna");
  expect((await comes(o, anna)).user).toBeNull();
  expect(await markOf(o, "Anna")).toEqual({ refused: false });
});

// The refusal comes while the click waits for its step.
it("no owner whom a refusal ended gives themselves the mark with an earlier click", async () => {
  const o = await openOffice();
  const session = await connected(o, "Anna");
  expect(
    (
      await api(o.srv, "/api/users/Anna", {
        method: "PATCH",
        session: o.session,
        body: { role: "owner" },
      })
    ).status,
  ).toBe(200);
  const gate = Promise.withResolvers<void>();
  const refusal = mutate(async () => {
    await gate.promise;
    refuseCompanyAccount(idOf("Anna"), true, { by: "provider", detail: null });
    endRefused(idOf("Anna"));
  });
  const answer = mark({ ...o, session }, "Anna");
  // Time to come to the step that waits.
  await Bun.sleep(50);
  gate.resolve();
  await refusal;
  expect((await answer)[0]).toBe(401);
  expect([standing("Anna"), await markOf(o, "Anna")]).toEqual([
    "refused",
    null,
  ]);
});
