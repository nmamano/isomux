// Company sign-in, a change of the groups and the members who are here (task
// ab6183d8, part 3): the question before it is saved.
//
// What this freezes:
//   - a wrong name in the allowed groups would close the office for everybody
//     within 15 minutes, and the users group as the owners group would give
//     everybody the office: the office says so first, and saves nothing;
//   - it counts by the last groups that the provider named, and never takes
//     groups that it did not read for none;
//   - the click confirms the numbers that the page showed, not any others;
//   - a change that costs nobody anything asks nothing.
//
// Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import type {
  CompanyAccessChangeWire,
  CompanyAccessWire,
} from "../../shared/contract-shapes.ts";
import {
  Browser,
  ENTRA,
  OKTA,
  TENANT,
  api,
  changesOf,
  chooseAccess,
  code,
  connect,
  connectedOffice,
  fx,
  idOf,
  newProvider,
  putAccess,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  signedIn,
  staff,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import type { OidcTestProvider } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const NONE: CompanyAccessChangeWire = {
  refused: 0,
  owners: 0,
  newOwners: 0,
  unknown: 0,
  you: null,
};
type Rule = Partial<Pick<CompanyAccessWire, "allowedGroups" | "ownersGroup">>;

// Owner Morgan and `names`, connected, each in "staff" and in the groups of
// `more`. Then only "staff" may come in.
async function officeOf(
  names: string[],
  more: Record<string, string[]> = {},
  p?: OidcTestProvider,
) {
  const o = await connectedOffice(names, p);
  const morgan = (o.people.Morgan = staff("morgan"));
  o.p.person = morgan;
  await connect(o.srv, o.owner.rawSessionId, "Morgan", o.p);
  for (const [name, groups] of Object.entries(more))
    o.people[name].claims!.groups = ["staff", ...groups];
  await chooseAccess(o.srv, o.owner, { allowedGroups: ["staff"] });
  if (Object.keys(more).length > 0) await turnAfter(16);
  return o;
}
type Office = Awaited<ReturnType<typeof officeOf>>;
// What the office says that the change does; nothing when it saves it.
async function asks(o: Pick<Office, "srv" | "owner">, over: Rule) {
  const r = await putAccess(o.srv, o.owner, over);
  if (r.status === 200) return null;
  expect([r.status, code(r)]).toEqual([409, "changes_access"]);
  return changesOf(r);
}
const saved = async ({ srv, owner }: Pick<Office, "srv" | "owner">) => {
  const { allowedGroups, ownersGroup } = (await settings(srv, owner)).access;
  return [allowedGroups, ownersGroup];
};
async function makeOwner({ srv, owner }: Office, name: string) {
  const r = await api(srv, `/api/users/${name}`, {
    method: "PATCH",
    session: owner.rawSessionId,
    body: { role: "owner" },
  });
  expect(r.status).toBe(200);
}

describe("a change of the live groups", () => {
  it("with a wrong name is saved only after the owner saw that everybody goes", async () => {
    const o = await officeOf(["Anna", "Bea"]);
    const typo = { allowedGroups: ["stafff"] };
    const shown = { ...NONE, refused: 3, you: "out" };
    expect(await asks(o, typo)).toEqual(shown as CompanyAccessChangeWire);
    expect(await saved(o)).toEqual([["staff"], null]);
    await turnAfter(16);
    expect(signedIn(o.sessions.Anna)).toBe("Anna");

    const yes = await putAccess(o.srv, o.owner, { ...typo, confirm: shown });
    expect(yes.status).toBe(200);
    expect(await saved(o)).toEqual([["stafff"], null]);
    await turnAfter(16);
    expect(
      ["Anna", "Bea", "Morgan"].map((n) => companyStanding(idOf(n))),
    ).toEqual(["refused", "refused", "refused"]);
  });

  it("counts whom it makes an owner, and which owners it takes the role from", async () => {
    const o = await officeOf(["Anna", "Olga"], {
      Anna: ["boss"],
      Morgan: ["boss"],
    });
    await makeOwner(o, "Olga");
    expect(await asks(o, { ownersGroup: "boss" })).toEqual({
      ...NONE,
      newOwners: 1,
      owners: 1,
    });
    // Everybody's group: it takes nothing, and gives Anna the office.
    expect(await asks(o, { ownersGroup: "staff" })).toEqual({
      ...NONE,
      newOwners: 1,
    });
    expect(await saved(o)).toEqual([["staff"], null]);
  });

  it("tells an owner who would lose the role themselves", async () => {
    const o = await officeOf(["Olga"], { Olga: ["boss"] });
    await makeOwner(o, "Olga");
    expect(await asks(o, { ownersGroup: "boss" })).toEqual({
      ...NONE,
      owners: 1,
      you: "member",
    });
  });

  it("says that the last owner loses the role only when somebody else becomes one", async () => {
    const o = await officeOf(["Anna"], { Anna: ["boss"] });
    // The office keeps its last owner.
    expect(await asks(o, { ownersGroup: "nobody" })).toBeNull();
    await chooseAccess(o.srv, o.owner, { ownersGroup: null });
    expect(await asks(o, { ownersGroup: "boss" })).toEqual({
      ...NONE,
      newOwners: 1,
      owners: 1,
      you: "member",
    });
  });

  it("asks nothing when nobody loses or gets anything by it", async () => {
    const o = await officeOf(["Anna", "Bea"], { Anna: ["writers"] });
    for (const over of [
      { allowedGroups: ["staff", "guests"] },
      { autoMembers: false },
      { newMembers: { rooms: [], pack: null } },
      { allowedGroups: null },
      { allowedGroups: ["staff"] },
    ])
      expect([over, await asks(o, over)]).toEqual([over, null]);

    // Who is out by the groups of now, and only waits for their check, is no
    // news of the next change.
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["writers"] });
    expect(await asks(o, { autoMembers: true } as Rule)).toBeNull();
    expect(await asks(o, { allowedGroups: ["nobody"] })).toEqual({
      ...NONE,
      refused: 1,
    });
  });

  it("does not count a member who is refused, disconnected or removed", async () => {
    const o = await officeOf(["Anna", "Bea", "Cleo", "Dan"]);
    o.p.endRefreshTokensOf("bea");
    await turnAfter(16);
    expect(companyStanding(idOf("Bea"))).toBe("refused");
    for (const path of ["/api/users/Cleo/company-account", "/api/users/Dan"]) {
      const r = await api(o.srv, path, {
        method: "DELETE",
        session: o.owner.rawSessionId,
      });
      expect(r.status).toBeLessThan(300);
    }
    expect((await asks(o, { allowedGroups: ["x"] }))?.refused).toBe(2);
  });

  it("counts a member with too many groups to name: no check can let them in", async () => {
    const o = await connectedOffice(["Anna"], newProvider(ENTRA));
    o.people.Anna.claims = {
      tid: TENANT,
      oid: "oid-anna",
      _claim_names: { groups: "src1" },
    };
    // The office reads the groups only for a rule that needs them.
    await chooseAccess(o.srv, o.owner, { ownersGroup: "boss" });
    await turnAfter(16);
    await chooseAccess(o.srv, o.owner, { ownersGroup: null });
    expect((await asks(o, { allowedGroups: ["staff"] }))?.refused).toBe(1);
  });

  it("with a draft: asks when the draft shares the groups, and not when it has its own", async () => {
    const o = await officeOf(["Anna"]);
    const typo = { allowedGroups: ["stafff"] };
    await putSettings(o.srv, o.owner, {
      ...requestOf(o.p),
      clientSecret: "n3w",
    });
    expect((await asks(o, typo))?.refused).toBe(2);
    await putSettings(o.srv, o.owner, requestOf(newProvider(ENTRA)));
    expect(await asks(o, typo)).toBeNull();
  });
});

describe("the groups that the office knows", () => {
  it("are not none because a check did not read them", async () => {
    const o = await connectedOffice(["Anna"]);
    // Okta: with "Everyone" a check does not ask for the groups.
    o.p.faults = { idToken: { groups: undefined } };
    await turnAfter(16);
    expect(o.p.seen("userinfo")).toEqual([]);
    // The sign-in named them.
    expect(await asks(o, { allowedGroups: ["staff"] })).toBeNull();
  });

  it("are gone after a restart, and the office says so until it asked again", async () => {
    const o = await officeOf(["Anna", "Bea"], { Anna: ["boss"] });
    const srv = (fx.server = await o.srv.restart());
    const now = { srv, owner: o.owner };
    // It cannot tell who loses access, so it does not say "nobody".
    const cuts: Rule = { allowedGroups: ["writers"] };
    expect(await asks(now, cuts)).toEqual({
      ...NONE,
      unknown: 3,
      you: "unknown",
    });
    // Of the owners group only an owner can lose something.
    expect(await asks(now, { ownersGroup: "boss" })).toMatchObject({
      refused: 0,
      owners: 0,
      you: "unknown",
    });
    // A group more takes nothing from anybody.
    expect(await asks(now, { allowedGroups: ["staff", "guests"] })).toBeNull();

    // The owner's own test names their groups.
    o.p.person = o.people.Morgan;
    await runTest(srv, o.owner, o.p);
    expect(await asks(now, cuts)).toEqual({
      ...NONE,
      refused: 1,
      unknown: 2,
      you: "out",
    });
    await companyCheckTurn();
    await turnAfter(16);
    expect(await asks(now, cuts)).toEqual({ ...NONE, refused: 3, you: "out" });
  });

  it("are known again from a sign-in", async () => {
    const o = await connectedOffice(["Anna"]);
    // Okta: with "Everyone" only a sign-in asks for the groups.
    o.p.faults = { idToken: { groups: undefined } };
    const srv = (fx.server = await o.srv.restart());
    const now = { srv, owner: o.owner };
    const cuts: Rule = { allowedGroups: ["writers"] };
    expect(await asks(now, cuts)).toEqual({ ...NONE, unknown: 1 });
    o.p.person = o.people.Anna;
    const anna = new Browser(srv);
    await anna.signIn(o.p);
    expect(anna.user()).toBe("Anna");
    expect(await asks(now, cuts)).toEqual({ ...NONE, refused: 1 });
  });

  it("matter for the first owners group to an owner, and at Entra to each member", async () => {
    // Entra: with more than 200 groups the office cannot tell, and that costs a
    // member their access only once a group counts.
    const seen: (number | undefined)[] = [];
    for (const issuer of [OKTA, ENTRA]) {
      const o = await connectedOffice(["Anna"], newProvider(issuer));
      o.p.person = staff("morgan");
      await connect(o.srv, o.owner.rawSessionId, "Morgan", o.p);
      const srv = (fx.server = await o.srv.restart());
      const now = { srv, owner: o.owner };
      seen.push((await asks(now, { ownersGroup: "boss" }))?.unknown);
      await resetCompanyFixture();
    }
    expect(seen).toEqual([1, 2]);
  });

  it("are not those of another claim", async () => {
    const o = await officeOf(["Anna"]);
    for (const person of Object.values(o.people))
      person.claims!.roles = ["isomux-member"];
    await putSettings(o.srv, o.owner, requestOf(o.p, { groupsClaim: "roles" }));
    o.p.person = o.people.Morgan;
    await runTest(o.srv, o.owner, o.p);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["isomux-member"] });
    // Nobody knows Anna's roles yet, and that stops no switch.
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    expect(await asks(o, { allowedGroups: ["staff"] })).toMatchObject({
      refused: 1,
      unknown: 1,
      you: "out",
    });
  });
});

describe("the click that confirms", () => {
  it("counts only for what the page showed, or less", async () => {
    const o = await officeOf(["Anna", "Bea"]);
    const typo = { allowedGroups: ["stafff"] };
    const real = { ...NONE, refused: 3, you: "out" };
    for (const confirm of [
      true,
      {},
      "yes",
      { ...real, refused: 2 },
      { ...real, refused: "9" },
      { ...real, you: null },
      { ...real, you: "member" },
    ]) {
      const r = await putAccess(o.srv, o.owner, { ...typo, confirm });
      expect([confirm, r.status, changesOf(r)]).toEqual([
        confirm,
        409,
        real as CompanyAccessChangeWire,
      ]);
    }
    expect(await saved(o)).toEqual([["staff"], null]);
    // Bea left meanwhile: that is less.
    const gone = await api(o.srv, "/api/users/Bea", {
      method: "DELETE",
      session: o.owner.rawSessionId,
    });
    expect(gone.status).toBeLessThan(300);
    const yes = await putAccess(o.srv, o.owner, { ...typo, confirm: real });
    expect(yes.status).toBe(200);
  });
});

describe("the switch", () => {
  it("asks the same for groups that changed while it was off, and only for what the office knows", async () => {
    const o = await officeOf(["Anna", "Bea"]);
    const { srv, owner } = o;
    await putEnabled(srv, owner, false);
    expect(await asks(o, { allowedGroups: ["stafff"] })).toBeNull();
    const shown = { ...NONE, refused: 3, you: "out" };
    const on = await putEnabled(srv, owner, true);
    expect([on.status, code(on), changesOf(on)]).toEqual([
      409,
      "changes_access",
      shown as CompanyAccessChangeWire,
    ]);
    expect((await settings(srv, owner)).enabled).toBe(false);
    expect((await putEnabled(srv, owner, true, true)).status).toBe(409);
    expect((await putEnabled(srv, owner, true, shown)).status).toBe(200);

    // After a restart it knows nobody's groups, and an unknown one is no reason
    // to stop the switch.
    await putEnabled(srv, owner, false);
    const next = (fx.server = await srv.restart());
    expect((await putEnabled(next, owner, true)).status).toBe(200);
  });

  it("asks nothing when the groups let everybody in", async () => {
    const { srv, owner } = await officeOf(["Anna"]);
    await putEnabled(srv, owner, false);
    expect((await putEnabled(srv, owner, true)).status).toBe(200);
  });
});
