// Company sign-in, the people who wait for an owner (task ab6183d8, part 3), in
// the real office: who is on the list, and the owners' card about them.
//
// What this freezes:
//   - the list says of each person who they are and why they wait, never their
//     account, and only of those who could come in if an owner lets them;
//   - it is bounded, outlives a restart, and forgets who came 30 days ago;
//   - when it cannot be read or written, nobody is locked out by it;
//   - the card names nobody, and tells of each person once.
//
// What each click does is in company-sign-in-decide.test.ts, who asks the owners
// in company-sign-in-new-member.test.ts, when the card opens in
// company-sign-in/owner-cards.test.ts, the page in
// ui/components/CompanyWaitingList.dom.test.tsx. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { saveWaiting, waitingEntries } from "../company-sign-in/accounts.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { MAX_WAITING, noteWaiting } from "../company-sign-in/waiting.ts";
import {
  ENTRA,
  adminSession,
  api,
  chooseAccess,
  code,
  fx,
  goLive,
  later,
  newProvider,
  putEnabled,
  putSettings,
  requestOf,
  runTest,
  signedIn,
  staff,
  storedFiles,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { createMember, getUserByName } from "../users.ts";
import { COMPANY_LINES_MAX } from "../../shared/company-sign-in.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import { confirmedMember } from "./email-sign-in-fixture.ts";
import {
  block,
  cards,
  click,
  comes,
  connected,
  names,
  onlyOne,
  openOffice,
  type Office,
  person,
  purgeMember,
  removeMember,
  resetNewPeople,
  waiting,
} from "./new-people-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

const DAY = 24 * 60;
beforeAll(warmUp, 30_000);
afterEach(resetNewPeople);

// The owners make each new member themselves.
const asking = (over: Parameters<typeof openOffice>[0] = {}) =>
  openOffice({ autoMembers: false, ...over });
const listed = async (o: Pick<Office, "srv" | "session">) =>
  (await waiting(o)).people.map((p) => p.name);
const linksOf = (o: Pick<Office, "srv">) =>
  join(o.srv.stateRoot, "company-sign-in/links.json");
const restarted = async (o: Office, beforeBoot?: () => void) => {
  const srv = (fx.server = await o.srv.restart({ beforeBoot }));
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return { ...o, srv };
};

describe("the list", () => {
  it("says of each person who they are and why they wait, the newest first", async () => {
    const o = await asking();
    await o.srv.seedMember("Anna Kim");
    await confirmedMember(o.srv, o.owner, "Bo", "bo@acme.example");
    await connected(o, "Bo", person("Bo", { sub: "id-bo" }));
    await connected(o, "Cleo", person("Cleo", { sub: "id-cleo" }));
    await connected(o, "Dana", person("Dana", { sub: "id-dana" }));
    await connected(o, "Eve", person("Eve", { sub: "id-eve" }));
    const cleo = await removeMember(o, "Cleo");
    await purgeMember(o, await removeMember(o, "Dana"));
    // And an owner added Eve again, by hand.
    await purgeMember(o, await removeMember(o, "Eve"));
    await o.srv.seedMember("Eve");
    const start = Date.now();
    const at: number[] = [];
    for (const [sub, name, over] of [
      ["id-nora", "Nora", {}],
      ["id-kim", "ANNA  KIM", { email: "kim@else.example" }],
      ["id-bob", "Bob", { email: "bo@acme.example" }],
      ["id-cleo", "Cleo", {}],
      ["id-dana", "Dana", {}],
      ["id-eve", "Eve", {}],
    ] as const) {
      later(1);
      at.unshift(Math.round((Date.now() - start) / 60_000));
      const got = await comes(o, person(name, { sub, ...over }));
      expect([got.res.status, got.page, got.user]).toEqual([
        403,
        "waiting",
        null,
      ]);
    }
    const res = await waiting(o);
    const line = (
      name: string,
      why: string,
      member: string | null,
      over: object = {},
    ) => ({
      id: expect.any(String),
      name,
      email: `${name.toLowerCase()}@acme.example`,
      groups: ["staff"],
      at: expect.any(Number),
      why,
      member,
      connect: false,
      restore: false,
      newName: "",
      ...over,
    });
    expect(res).toEqual({
      people: [
        line("Eve", "removed", "Eve", { connect: true }),
        line("Dana", "removed", null, { newName: "Dana" }),
        // The removed member keeps the name.
        line("Cleo", "removed", "Cleo", { restore: true }),
        // Bo has an account.
        line("Bob", "same-email", "Bo", {
          email: "bo@acme.example",
          newName: "Bob",
        }),
        line("ANNA  KIM", "same-name", "Anna Kim", {
          email: "kim@else.example",
          connect: true,
        }),
        line("Nora", "new", null, { newName: "Nora" }),
      ],
      more: false,
    } as never);
    expect(res.people.map((p) => Math.round((p.at - start) / 60_000))).toEqual(
      at,
    );
    expect(new Set(res.people.map((p) => p.id)).size).toBe(6);
    // The account is nobody's to see.
    expect(JSON.stringify(res)).not.toMatch(/id-|okta/);
    // The end of Cleo's 30 days takes nobody off the list.
    await purgeMember(o, cleo);
    const then = (await waiting(o)).people;
    expect(then.map((p) => p.id)).toEqual(res.people.map((p) => p.id));
    expect(then.find((p) => p.name === "Cleo")).toMatchObject({
      why: "removed",
      member: null,
      restore: false,
      newName: "Cleo",
    });
  });

  it("offers no owner's record to an account", async () => {
    const o = await asking();
    await comes(o, person("Morgan"));
    expect(await onlyOne(o)).toMatchObject({
      why: "same-name",
      member: "Morgan",
      connect: false,
    });
  });

  it("has a person once, as they were at their last try, which starts the 30 days again", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const first = await onlyOne(o);
    later(20 * DAY);
    const again = person("Nora Lee", {
      sub: "nora",
      email: "lee@acme.example",
    });
    again.claims!.groups = ["ops"];
    await comes(o, again);
    const second = await onlyOne(o);
    expect(second).toMatchObject({
      id: first.id,
      name: "Nora Lee",
      email: "lee@acme.example",
      groups: ["ops"],
    });
    expect(second.at).toBeGreaterThan(first.at);
    later(20 * DAY);
    const then = await restarted(o);
    expect(await onlyOne(then)).toEqual(second);
    later(11 * DAY);
    expect(await waiting(then)).toEqual({ people: [], more: false });
    // Also off the disk, with no other person's help.
    await companyCheckTurn();
    expect(
      storedFiles(then.srv).filter((f) => f.text.includes("Nora Lee")),
    ).toEqual([]);
    await comes(then, person("Pia"));
    expect(await listed(then)).toEqual(["Pia"]);
  });

  // Whoever can come in by themselves needs no owner, and is back on the list
  // when they no longer can.
  const own: [
    string,
    (o: Office) => Promise<unknown>,
    ((o: Office) => Promise<unknown>) | null,
  ][] = [
    [
      "new people become members now",
      (o) => chooseAccess(o.srv, o.owner, { autoMembers: true }),
      (o) => chooseAccess(o.srv, o.owner, { autoMembers: false }),
    ],
    [
      "a member has their address now",
      (o) => confirmedMember(o.srv, o.owner, "N. Lee", "nora@acme.example"),
      null,
    ],
  ];
  it.each(own)("leaves out who can come in: %s", async (_why, open, close) => {
    const o = await asking();
    await comes(o, person("Nora"));
    const shown = await onlyOne(o);
    await open(o);
    expect(await listed(o)).toEqual([]);
    expect(await click(o, shown, "create", "Nora")).toEqual([409, "changed"]);
    await close?.(o);
    if (close) expect(await onlyOne(o)).toEqual(shown);
    else expect((await comes(o, person("Nora"))).user).toBe("N. Lee");
  });

  it("forgets a person whose account a member has", async () => {
    const o = await asking();
    // Only the account finds her: no address of hers does.
    const nora = person("Nora");
    nora.claims!.email_verified = false;
    await comes(o, nora);
    await chooseAccess(o.srv, o.owner, { autoMembers: true });
    expect((await comes(o, nora)).user).toBe("Nora");
    await chooseAccess(o.srv, o.owner, { autoMembers: false });
    const r = await api(o.srv, "/api/users/Nora/company-account", {
      method: "DELETE",
      session: o.session,
    });
    expect(r.status).toBe(204);
    expect(await listed(o)).toEqual([]);
  });

  it("has only who may come in by the groups of now, and forgets whom a try found outside", async () => {
    const o = await asking({ allowedGroups: ["staff"] });
    const nora = person("Nora");
    await comes(o, nora);
    const shown = await onlyOne(o);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["else"] });
    expect(await listed(o)).toEqual([]);
    expect(await click(o, shown, "create", "Nora")).toEqual([409, "changed"]);
    expect(names()).toEqual(["Morgan"]);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["staff"] });
    expect(await listed(o)).toEqual(["Nora"]);

    nora.claims!.groups = ["guests"];
    expect((await comes(o, nora)).page).toBe("notAllowed");
    expect(await listed(o)).toEqual([]);
    await chooseAccess(o.srv, o.owner, { allowedGroups: null });
    expect(await listed(o)).toEqual([]);
  });

  it("keeps a person whose groups came from another claim, which say nothing now", async () => {
    const o = await asking({ allowedGroups: ["staff"], ownersGroup: "boss" });
    const nora = person("Nora");
    nora.claims!.groups = ["staff", "boss"];
    await comes(o, nora);
    const shown = await onlyOne(o);
    o.p.person = staff("it-admin");
    o.p.person.claims = { ...o.p.person.claims, roles: ["crew"] };
    const { srv, owner } = o;
    await putSettings(srv, owner, requestOf(o.p, { groupsClaim: "roles" }));
    await runTest(srv, owner, o.p);
    await chooseAccess(srv, owner, {
      allowedGroups: ["crew"],
      ownersGroup: "boss",
      autoMembers: false,
    });
    await putEnabled(srv, owner, true);
    expect(await onlyOne(o)).toEqual(shown);
    // "boss" of the old claim makes no owner: a member like any other.
    expect((await click(o, shown, "create", "Nora"))[0]).toBe(200);
    expect(getUserByName("Nora")).toMatchObject({
      role: "member",
      notifRooms: [],
    });
  });

  it("is of the provider of now", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const shown = await onlyOne(o);
    // A full list of an earlier provider keeps nobody out.
    const [nora] = waitingEntries();
    saveWaiting(
      Array.from({ length: MAX_WAITING }, (_, i) =>
        i === 0 ? nora : { ...nora, id: `id-${i}`, accountId: `crowd-${i}` },
      ),
    );
    const next = newProvider(ENTRA);
    next.person = staff("it-admin");
    installProviders(next);
    await goLive(o.srv, o.owner, next);
    expect(await listed(o)).toEqual([]);
    expect(await click(o, shown, "create", "Nora")).toEqual([409, "changed"]);
    expect((await comes({ srv: o.srv, p: next }, person("Pia"))).page).toBe(
      "waiting",
    );
    expect(await listed(o)).toEqual(["Pia"]);
  });

  it("is empty while company sign-in is off, and nobody is let in then", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const shown = await onlyOne(o);
    await putEnabled(o.srv, o.owner, false);
    expect(await waiting(o)).toEqual({ people: [], more: false });
    expect(await click(o, shown, "create", "Nora")).toEqual([409, "off"]);
    expect(names()).toEqual(["Morgan"]);
    await putEnabled(o.srv, o.owner, true);
    expect(await onlyOne(o)).toEqual(shown);
  });

  it("is for owners only", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const shown = await onlyOne(o);
    const mia = { ...o, session: (await o.srv.seedMember("Mia")).rawSessionId };
    const r = await api(o.srv, "/api/company-sign-in/waiting", {
      session: mia.session,
    });
    expect(r.status).toBe(403);
    expect((await click(mia, shown, "create", "Nora"))[0]).toBe(403);
    expect(names()).toEqual(["Mia", "Morgan"]);
  });
});

describe("what the provider sends", () => {
  it("is cut to a sane length, and the groups that the rules name stay", async () => {
    const o = await asking({ allowedGroups: ["staff"], ownersGroup: "boss" });
    const long = person("x");
    // The cut is in the middle of a letter of two units.
    long.name = `Nora ${"n".repeat(250)}${"\u{1F600}".repeat(3000)}`;
    long.email = `${"e".repeat(5000)}@acme.example`;
    const crowd = Array.from(
      { length: 300 },
      (_, i) => `g${i} ${"g".repeat(900)}`,
    );
    long.claims!.groups = [...crowd, "boss", "staff"];
    await comes(o, long);
    const { name, email, groups, newName } = await onlyOne(o);
    expect(name).toStartWith("Nora nnn");
    expect(name!.isWellFormed()).toBe(true);
    expect([name!.length <= 256, email!.length <= 256]).toEqual([true, true]);
    expect(newName).toHaveLength(64);
    expect(groups.length).toBeLessThanOrEqual(50);
    expect(groups).toContain("boss");
    expect(groups).toContain("staff");
    expect(Math.max(...(groups as string[]).map((g) => g.length))).toBe(256);
  });

  it("can be too many groups, also after a restart", async () => {
    const provider = newProvider(ENTRA);
    const o = await openOffice({ autoMembers: false }, { provider });
    const nora = person("Nora");
    delete nora.claims!.groups;
    nora.claims!._claim_names = { groups: "src1" };
    await comes(o, nora);
    expect((await onlyOne(o)).groups).toBe("too-many");
    expect((await onlyOne(await restarted(o))).groups).toBe("too-many");
  });
});

describe("a full list", () => {
  it("takes nobody more, says so, and an owner's Dismiss makes room", async () => {
    const o = await asking();
    const nth = (i: number) => ({
      issuer: o.p.issuer,
      accountId: `crowd-${i}`,
      name: `Crowd ${i}`,
      email: null,
      emailVerified: false,
      groups: [],
    });
    // One write for most of them: each try writes the whole list.
    expect(noteWaiting(nth(0))).toBe(true);
    const [first] = waitingEntries();
    const early = MAX_WAITING - 5;
    saveWaiting(
      Array.from({ length: early }, (_, i) => early - 1 - i).map((i) =>
        i === 0 ? first : { ...first, ...nth(i), id: `id-${i}` },
      ),
    );
    for (let i = early; i < MAX_WAITING; i++)
      expect([i, noteWaiting(nth(i))]).toEqual([i, true]);
    expect((await waiting(o)).more).toBe(false);
    for (let i = 0; i < 2; i++) {
      // The owners do not hear of them, and the page does not say that they do.
      expect((await comes(o, person("Nora"))).page).toBe("unknownPerson");
      const full = await waiting(o);
      expect([full.people.length, full.more]).toEqual([MAX_WAITING, true]);
      expect(full.people.map((p) => p.name)).not.toContain("Nora");
    }
    await putEnabled(o.srv, o.owner, false);
    expect(await waiting(o)).toEqual({ people: [], more: false });
    await putEnabled(o.srv, o.owner, true);
    // Who is on it comes again as before.
    expect(noteWaiting(nth(7))).toBe(true);

    // Whom an owner lets in leaves a place too.
    const { people, more } = await waiting(o);
    expect(more).toBe(true);
    expect((await click(o, people[0], "create", "Crowd"))[0]).toBe(200);
    expect((await waiting(o)).more).toBe(false);
    expect(noteWaiting(nth(MAX_WAITING))).toBe(true);
    expect(noteWaiting(nth(MAX_WAITING + 1))).toBe(false);
    expect((await waiting(o)).more).toBe(true);

    // Of two dismissed ones the oldest gives way, and the other stays dismissed.
    const newer = people.at(-2)!;
    const last = people.at(-1)!;
    expect((await click(o, last, "dismiss"))[0]).toBe(200);
    expect((await click(o, newer, "dismiss"))[0]).toBe(200);
    expect((await waiting(o)).more).toBe(false);
    expect((await comes(o, person("Nora"))).page).toBe("waiting");
    expect(noteWaiting(nth(Number(newer.name!.split(" ")[1])))).toBe(false);
    const now = await waiting(o);
    expect([now.people.length, now.more]).toEqual([MAX_WAITING, false]);
    expect(now.people.map((p) => p.id)).toContain(newer.id);
    expect(now.people[1].name).toBe("Nora");
    // Nobody but the dismissed one gave way.
    expect(now.people.map((p) => p.name)).not.toContain(last.name);
    expect(now.people.filter((p) => p.name?.startsWith("Crowd"))).toHaveLength(
      MAX_WAITING - 1,
    );
    // After 30 days the old ones keep nobody out, also before they are swept.
    later(31 * DAY);
    expect(noteWaiting(nth(MAX_WAITING + 2))).toBe(true);
  });
});

describe("the files", () => {
  it("that cannot be written keep the page honest", async () => {
    const o = await asking();
    const end = block(o.srv, "company-sign-in/links.json");
    const { res, page } = await comes(o, person("Nora"));
    expect([res.status, page]).toEqual([403, "unknownPerson"]);
    end();
    expect(await listed(o)).toEqual([]);
    expect((await comes(o, person("Nora"))).page).toBe("waiting");
  });

  it("that cannot be read are said, and the person is there again with them", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const shown = await onlyOne(o);
    const [card] = await cards(o.srv, o.session);
    const good = readFileSync(linksOf(o), "utf8");
    const now = await restarted(o, () =>
      writeFileSync(linksOf(o), good.slice(0, -10)),
    );
    const admin = { ...now, session: await adminSession(now.srv, "Morgan") };
    const r = await api(now.srv, "/api/company-sign-in/waiting", {
      session: admin.session,
    });
    expect([r.status, code(r)]).toEqual([503, "records_unreadable"]);
    expect(await click(admin, shown, "create", "Nora")).toEqual([
      503,
      "records_unreadable",
    ]);
    writeFileSync(linksOf(o), good);
    await companyCheckTurn();
    expect(await onlyOne(now)).toEqual(shown);
    expect((await cards(now.srv, now.session)).map((a) => a.id)).toEqual([
      card.id,
    ]);
  });

  it("lose a broken entry alone", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    await comes(o, person("Pia"));
    const now = await restarted(o, () => {
      const links = JSON.parse(readFileSync(linksOf(o), "utf8"));
      links.waiting[0].groups = 7;
      writeFileSync(linksOf(o), JSON.stringify(links));
    });
    expect(await listed(now)).toEqual(["Nora"]);
  });

  // The list decides nothing by itself, so it never closes the office.
  it.each<[string, (now: object[]) => unknown]>([
    ["of before there was a list", () => undefined],
    ["with a broken list", () => "broken"],
    ["with a broken entry", ([nora]) => [{ ...nora, groups: 7 }]],
  ])("%s keep everybody in", async (_what, broken) => {
    const o = await asking();
    const mia = await connected(o, "Mia");
    await comes(o, person("Nora"));
    const now = await restarted(o, () => {
      const links = JSON.parse(readFileSync(linksOf(o), "utf8"));
      expect(links.waiting).toHaveLength(1);
      writeFileSync(
        linksOf(o),
        JSON.stringify({ ...links, waiting: broken(links.waiting) }),
      );
    });
    expect(signedIn(mia)).toBe("Mia");
    expect(await waiting(now)).toEqual({ people: [], more: false });
    await comes(now, person("Nora"));
    expect(await listed(now)).toEqual(["Nora"]);
    expect((await comes(now, person("Mia"))).user).toBe("Mia");
  });
});

describe("the owners' card", () => {
  const ids = async (o: Pick<Office, "srv" | "session">) =>
    (await cards(o.srv, o.session)).map((a) => a.id);
  const dismissCard = async (o: Office, id: string) => {
    const r = await api(o.srv, `/api/asks/${id}/dismiss`, {
      method: "POST",
      session: o.session,
      body: {},
    });
    expect(r.status).toBeLessThan(300);
  };

  it.each<[string, (o: Office) => Promise<unknown>]>([
    ["an owner's Dismiss", async (o) => click(o, await onlyOne(o), "dismiss")],
    [
      "an owner's Create",
      async (o) => click(o, await onlyOne(o), "create", "Pia"),
    ],
    [
      "an owner's Connect",
      async (o) => {
        createMember("Pia", { role: "member" });
        await click(o, await onlyOne(o), "connect");
      },
    ],
    [
      "a try that the groups refuse",
      (o) => {
        const pia = person("Pia");
        pia.claims!.groups = ["guests"];
        return comes(o, pia);
      },
    ],
  ])(
    "comes with the try, names nobody, and goes when nobody waits, after %s",
    async (_what, ends) => {
      const o = await asking({ allowedGroups: ["staff"] });
      expect(await ids(o)).toEqual([]);
      await comes(o, person("Nora"));
      const [card, ...more] = await cards(o.srv, o.session);
      expect(more).toEqual([]);
      expect(card).toMatchObject({ priority: "P2", companyWaitingCard: true });
      expect([card.page, card.companyPausedCard]).toEqual([
        undefined,
        undefined,
      ]);
      expect(JSON.stringify(card)).not.toMatch(/nora/i);
      await comes(o, person("Pia"));
      expect(await ids(o)).toEqual([card.id]);
      const { people } = await waiting(o);
      await click(
        o,
        people.find((p) => p.name === "Nora")!,
        "dismiss",
      );
      expect(await ids(o)).toEqual([card.id]);
      await ends(o);
      expect(await ids(o)).toEqual([]);
    },
  );

  it("tells nothing of a person whom an owner dismissed before it did", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    // In the same 15 minutes, so no card tells of her yet.
    await comes(o, person("Pia"));
    const pia = (await waiting(o)).people.find((p) => p.name === "Pia")!;
    await click(o, pia, "dismiss");
    await Bun.sleep(2);
    await comes(o, person("Pia"));
    await dismissCard(o, (await ids(o))[0]);
    await turnAfter(16);
    expect(await ids(o)).toEqual([]);
    expect(await listed(o)).toEqual(["Pia", "Nora"]);
  });

  it("tells of each person once, over a restart too", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    await dismissCard(o, (await ids(o))[0]);
    // With no write after the card.
    const back = await restarted(o);
    await turnAfter(16);
    expect(await ids(back)).toEqual([]);
    await comes(back, person("Nora"));
    await turnAfter(16);
    expect(await ids(back)).toEqual([]);
    const now = await restarted(back);
    await turnAfter(16);
    expect(await ids(now)).toEqual([]);
    expect(await listed(now)).toEqual(["Nora"]);
    await comes(now, person("Pia"));
    expect(await ids(now)).toHaveLength(1);
  });

  // The card holds the place of its list while it reads it (task 557ce78d).
  it("tells an owner's page the lines of its list, and again when they change, as the same card", async () => {
    const o = await asking();
    await o.srv.seedMember("Anna Kim");
    await comes(o, person("Nora"));
    const [card] = await cards(o.srv, o.session);
    expect(card.companyLines).toEqual([false]);

    const page = await o.srv.connectWs(o.session);
    await page.waitFor("full_state");
    const pushed = () =>
      (page.messages as { type: string; entry: AskMemberWire }[])
        .filter((m) => m.type === "ask_upserted")
        .map((m) => m.entry);
    expect(pushed()).toEqual([]);
    // In the same 15 minutes, so no new card tells of her.
    await comes(o, person("ANNA KIM", { sub: "id-kim" }));
    await until(() => pushed().length > 0);
    expect(pushed().at(-1)).toEqual({ ...card, companyLines: [true, false] });
    // As the list: she is first, and can be connected.
    const { people } = await waiting(o);
    expect(people.map((p) => p.connect || p.restore)).toEqual([true, false]);
    expect(await cards(o.srv, o.session)).toEqual([pushed().at(-1)!]);

    // Nothing changed, so no page hears of it; then something did.
    const heard = pushed().length;
    await companyCheckTurn();
    await companyCheckTurn();
    expect((await click(o, people[0], "dismiss"))[0]).toBe(200);
    await until(() => pushed().length > heard);
    expect(
      pushed()
        .slice(heard)
        .map((entry) => entry.companyLines),
    ).toEqual([[false]]);
    page.close();
  });

  it("tells no more lines than fill the list", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    const [nora] = waitingEntries();
    saveWaiting(
      Array.from({ length: COMPANY_LINES_MAX + 3 }, (_, i) =>
        i === 0 ? nora : { ...nora, id: `id-${i}`, accountId: `crowd-${i}` },
      ),
    );
    expect(await listed(o)).toHaveLength(COMPANY_LINES_MAX + 3);
    const [card] = await cards(o.srv, o.session);
    expect(card.companyLines).toEqual(Array(COMPANY_LINES_MAX).fill(false));
  });

  it("goes with company sign-in, and does not come back with it", async () => {
    const o = await asking();
    await comes(o, person("Nora"));
    expect(await ids(o)).toHaveLength(1);
    await putEnabled(o.srv, o.owner, false);
    expect(await ids(o)).toEqual([]);
    await putEnabled(o.srv, o.owner, true);
    await turnAfter(16);
    expect(await ids(o)).toEqual([]);
    expect(await listed(o)).toEqual(["Nora"]);
  });
});
