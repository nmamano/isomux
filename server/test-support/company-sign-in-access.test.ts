// Company sign-in, who may come in and what a new member gets (task ab6183d8,
// part 3): the values over the real routes, and the rules that follow from them.
//
// What this freezes:
//   - the groups belong to a provider and its groups claim: another one starts
//     with no choice, and its values judge only its own test and its own account;
//   - values that cannot work save nothing, and an old page overwrites nothing;
//   - a settings file with a damaged value lets nobody in, never everybody;
//   - an answer that did not read the groups which the rules need refuses nobody.
//
// What a change does to the members who are here is in
// company-sign-in-access-change.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { failingChecks } from "../company-sign-in/check.ts";
import {
  loadCompanySignIn,
  nextProvider,
  rulesFor,
  type CompanySignInSettings,
} from "../company-sign-in/settings.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import type {
  CompanySignInReq,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import type { SeededIdentity, TestServer } from "./harness.ts";
import {
  Browser,
  ENTRA,
  GOOGLE,
  OKTA,
  account,
  api,
  chooseAccess,
  code,
  confirmOffer,
  connectedOffice,
  fx,
  idOf,
  liveOffice,
  newProvider,
  putAccess,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  shownOffice,
  signedIn,
  staff,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const answerOf = async (r: ReturnType<typeof putAccess>) => {
  const res = await r;
  return [res.status, code(res)];
};
const chosen = async (srv: TestServer, owner: SeededIdentity) => {
  const { access } = await settings(srv, owner);
  return access.chosen ? [access.allowedGroups, access.ownersGroup] : null;
};

describe("the values", () => {
  it("are the owner's own after a save and a restart, and start with no choice of groups", async () => {
    const { srv: before, owner } = await shownOffice();
    expect(await answerOf(putAccess(before, owner))).toEqual([
      409,
      "provider_needed",
    ]);
    await putSettings(before, owner, requestOf(newProvider()));
    expect((await settings(before, owner)).access).toMatchObject({
      chosen: false,
      autoMembers: true,
      newMembers: { rooms: [], pack: MEMBER_PACK_PRESETS.workWithAgents },
    });
    const room = before.agentManager.createRoom("Welcome");
    const wanted = {
      // A name counts exactly as the provider sends it.
      allowedGroups: ["isomux ", "/staff/All"],
      ownersGroup: "boss",
      autoMembers: false,
      newMembers: { rooms: [room], pack: MEMBER_PACK_PRESETS.readOnly },
    };
    const r = await putAccess(before, owner, wanted);
    expect(r.status).toBe(200);
    expect((r.body as unknown as CompanySignInWire).access).toMatchObject({
      ...wanted,
      chosen: true,
    });
    const srv = (fx.server = await before.restart());
    expect((await settings(srv, owner)).access).toMatchObject(wanted);

    // Full access, and nobody of the owners' group.
    const open = { ownersGroup: "", newMembers: { rooms: [], pack: null } };
    expect((await putAccess(srv, owner, open)).status).toBe(200);
    expect((await settings(srv, owner)).access).toMatchObject({
      ...wanted,
      ...open,
      ownersGroup: null,
    });
  });

  it("are refused when they cannot work, each with its code, and nothing is saved", async () => {
    const { srv, owner } = await shownOffice();
    await putSettings(srv, owner, requestOf(newProvider()));
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    const { access } = await settings(srv, owner);
    const pack = MEMBER_PACK_PRESETS.readOnly;
    const cases: [string, Record<string, unknown>][] = [
      ["groups_needed", { allowedGroups: [] }],
      ["invalid_request", { allowedGroups: "staff" }],
      ["invalid_request", { allowedGroups: undefined }],
      ["invalid_request", { allowedGroups: ["staff", " "] }],
      ["invalid_request", { allowedGroups: ["staff", 7] }],
      ["invalid_request", { allowedGroups: ["x".repeat(257)] }],
      ["invalid_request", { ownersGroup: 7 }],
      ["invalid_request", { ownersGroup: "x".repeat(257) }],
      ["invalid_request", { autoMembers: "yes" }],
      ["invalid_request", { newMembers: undefined }],
      ["invalid_rooms", { newMembers: { rooms: ["no-such-room"], pack } }],
      ["invalid_rooms", { newMembers: { rooms: "all", pack } }],
      // Null is full access: a pack that does not parse must not become it.
      ["invalid_pack", { newMembers: { rooms: [], pack: { areas: {} } } }],
      ["invalid_pack", { newMembers: { rooms: [], pack: "readOnly" } }],
      ["invalid_pack", { newMembers: { rooms: [] } }],
    ];
    const answers: unknown[] = [];
    for (const [, over] of cases)
      answers.push(await answerOf(putAccess(srv, owner, over)));
    expect(answers).toEqual(cases.map(([wanted]) => [422, wanted]));
    expect((await settings(srv, owner)).access).toEqual(access);
  });

  it("at Google are everyone of the domain, and that is a choice too", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider(GOOGLE);
    installProviders(p);
    p.person = staff("morgan");
    await putSettings(srv, owner, requestOf(p));
    await runTest(srv, owner, p);
    for (const over of [{ allowedGroups: ["staff"] }, { ownersGroup: "boss" }])
      expect(await answerOf(putAccess(srv, owner, over))).toEqual([
        422,
        "groups_not_supported",
      ]);
    expect((await settings(srv, owner)).blockers).toEqual(["groups_needed"]);
    expect((await putAccess(srv, owner)).status).toBe(200);
    expect((await putEnabled(srv, owner, true)).status).toBe(200);
  });

  it("of a page that is old by now overwrite nothing", async () => {
    const { srv, owner } = await shownOffice();
    await putSettings(srv, owner, requestOf(newProvider()));
    await chooseAccess(srv, owner, { allowedGroups: ["staff", "contractors"] });
    const { version } = (await settings(srv, owner)).access;
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    const old = { version, allowedGroups: ["staff", "contractors"] };
    expect(await answerOf(putAccess(srv, owner, old))).toEqual([
      409,
      "changed",
    ]);
    // Also when only the provider that they are for is another one.
    const okta = (await settings(srv, owner)).access.version;
    await putSettings(srv, owner, requestOf(newProvider(ENTRA)));
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    const late = { version: okta, allowedGroups: ["guests"] };
    expect(await answerOf(putAccess(srv, owner, late))).toEqual([
      409,
      "changed",
    ]);
    expect(await chosen(srv, owner)).toEqual([["staff"], null]);
    await putSettings(srv, owner, requestOf(newProvider()));
    for (const version of [undefined, 7])
      expect((await putAccess(srv, owner, { version })).status).not.toBe(200);
  });

  it("leave out a room that is gone, and the next save works", async () => {
    const { srv, owner } = await shownOffice();
    await putSettings(srv, owner, requestOf(newProvider()));
    const stays = srv.agentManager.createRoom("Stays");
    const goes = srv.agentManager.createRoom("Goes");
    await chooseAccess(srv, owner, {
      newMembers: { rooms: [goes, stays], pack: null },
    });
    const { version } = (await settings(srv, owner)).access;
    const gone = await api(srv, `/api/rooms/${goes}`, {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(gone.status).toBeLessThan(300);
    const { access } = await settings(srv, owner);
    expect(access.newMembers.rooms).toEqual([stays]);
    // The open page is not old for that.
    expect(access.version).toBe(version);
    expect((await putAccess(srv, owner)).status).toBe(200);
  });
});

describe("the provider that they belong to", () => {
  it("is the issuer with its groups claim: another one starts with no choice, a new client or secret keeps it", async () => {
    const { srv, owner, p } = await liveOffice();
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    type Choice = Awaited<ReturnType<typeof chosen>>;
    const drafts: [Partial<CompanySignInReq>, Choice][] = [
      [{ clientSecret: "n3w" }, [["staff"], null]],
      [{ clientId: "another-client" }, [["staff"], null]],
      [{ groupsClaim: "roles" }, null],
      [{ issuer: ENTRA }, null],
    ];
    for (const [over, want] of drafts) {
      const body = { ...requestOf(p), ...over };
      expect((await putSettings(srv, owner, body)).status).toBe(200);
      expect([over, await chosen(srv, owner)]).toEqual([over, want]);
    }
    // The draft's own choice does not touch the live one.
    await chooseAccess(srv, owner, { allowedGroups: ["an-object-id"] });
    expect(await chosen(srv, owner)).toEqual([["an-object-id"], null]);
    await putSettings(srv, owner, { draft: null });
    expect(await chosen(srv, owner)).toEqual([["staff"], null]);
  });

  it("judges each check of a live member by the live groups while a draft waits", async () => {
    const { srv, owner, people, sessions } = await connectedOffice([
      "Anna",
      "Bea",
    ]);
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    await putSettings(srv, owner, requestOf(newProvider(ENTRA)));
    await chooseAccess(srv, owner, { allowedGroups: null });
    people.Bea.claims!.groups = ["guests"];
    await turnAfter(16);
    expect([signedIn(sessions.Anna), signedIn(sessions.Bea)]).toEqual([
      "Anna",
      null,
    ]);
  });

  it("judges the test of a draft, and the account that it brings, by the draft's groups", async () => {
    // At the first provider, and beside a live one that lets this person in.
    for (const live of [false, true]) {
      const { srv, owner } = live ? await liveOffice() : await shownOffice();
      const p = newProvider(ENTRA);
      p.person = staff("morgan");
      installProviders(p);
      if (live) await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
      await putSettings(srv, owner, requestOf(p));
      await runTest(srv, owner, p);
      const now = async () => {
        const { test } = await settings(srv, owner);
        if (!test?.ok) throw new Error(JSON.stringify(test));
        return test;
      };
      expect(await now()).toMatchObject({ groups: ["staff"], entry: null });
      const connects = async () =>
        confirmOffer(srv, owner.rawSessionId, "Morgan", (await now()).offer);
      // Each save shows in the result, with no new test.
      const entries: [string[] | null, string | null, string][] = [
        [["boss"], null, "not_in_group"],
        // The owners group alone lets nobody in.
        [["boss"], "staff", "not_in_group"],
        [["staff", "boss"], "boss", "member"],
        [null, "staff", "owner"],
        [["staff"], "staff", "owner"],
      ];
      for (const [allowedGroups, ownersGroup, want] of entries) {
        await chooseAccess(srv, owner, { allowedGroups, ownersGroup });
        expect([allowedGroups, ownersGroup, (await now()).entry]).toEqual([
          allowedGroups,
          ownersGroup,
          want,
        ]);
        if (want === "not_in_group")
          expect(await connects()).toEqual([409, "not_allowed"]);
      }
      expect(await connects()).toEqual([204, undefined]);
      expect((await account(srv, owner.rawSessionId, "Morgan")).connected).toBe(
        true,
      );
      await resetCompanyFixture();
    }
  });
});

// A check waits for the provider, and meanwhile the owner changes what the
// office reads of the answer.
describe("a check that is on its way", () => {
  async function held(change: (o: Office) => Promise<void>) {
    const o = await connectedOffice(["Anna"]);
    // Okta's ID token has no groups, and with "Everyone" nobody asks for them.
    o.p.faults = { idToken: { groups: undefined } };
    let open = () => {};
    o.p.holdToken = new Promise((done) => (open = done));
    const turn = turnAfter(16);
    await until(() => o.p.tokenRequestsHeld === 1);
    o.p.holdToken = null;
    await change(o);
    open();
    await turn;
    return o;
  }
  type Office = Awaited<ReturnType<typeof connectedOffice>>;
  const judged = (o: Office) => [
    companyStanding(idOf("Anna")),
    signedIn(o.sessions.Anna),
    failingChecks(),
  ];

  it("refuses nobody for groups that it did not read, and the next turn asks for them", async () => {
    const o = await held(({ srv, owner }) =>
      chooseAccess(srv, owner, { allowedGroups: ["staff"] }),
    );
    expect(o.p.seen("userinfo")).toEqual([]);
    expect(judged(o)).toEqual(["open", "Anna", []]);
    o.people.Anna.claims!.groups = ["guests"];
    await turnAfter(1);
    expect(o.p.seen("userinfo")).toHaveLength(1);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
  });

  it("refuses nobody for the names of the claim before", async () => {
    const o = await held(async ({ srv, owner, p, people }) => {
      p.faults = {};
      people.Anna.claims!.roles = ["isomux-member"];
      await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
      await putSettings(srv, owner, requestOf(p, { groupsClaim: "roles" }));
      p.person = people.Anna;
      await runTest(srv, owner, p);
      await chooseAccess(srv, owner, { allowedGroups: ["isomux-member"] });
      expect((await putEnabled(srv, owner, true)).status).toBe(200);
    });
    expect((await settings(o.srv, o.owner)).provider).toMatchObject({
      issuer: OKTA,
      groupsClaim: "roles",
    });
    expect(judged(o)).toEqual(["open", "Anna", []]);
    const asked = o.p.seen("token").length;
    await turnAfter(1);
    expect(o.p.seen("token")).toHaveLength(asked + 1);
    expect(judged(o)).toEqual(["open", "Anna", []]);
  });
});

describe("the settings file", () => {
  type File = Record<string, unknown> & {
    groups: Record<string, unknown>;
    newMembers: Record<string, unknown>;
  };
  const only = (file: File) => Object.keys(file.groups)[0];
  it.each<[string, (file: File) => void]>([
    ["groups that are a list", (f) => (f.groups = [] as never)],
    ["no choice for the live provider", (f) => (f.groups = {})],
    ["no groups at all", (f) => delete (f as Partial<File>).groups],
    [
      "nothing of who may come in",
      (f) => {
        const { groups: _g, autoMembers: _a, newMembers: _n, ...rest } = f;
        for (const key of Object.keys(f)) delete f[key];
        Object.assign(f, rest);
      },
    ],
    [
      "allowed groups that are a text",
      (f) => (f.groups[only(f)] = { allowed: "staff", owners: null }),
    ],
    [
      "allowed groups that are not there",
      (f) => (f.groups[only(f)] = { owners: null }),
    ],
    [
      "an empty list",
      (f) => (f.groups[only(f)] = { allowed: [], owners: null }),
    ],
    [
      "an owners group that is a number",
      (f) => (f.groups[only(f)] = { allowed: null, owners: 7 }),
    ],
    ["a switch that is a text", (f) => (f.autoMembers = "no")],
    ["a pack that does not parse", (f) => (f.newMembers.pack = { areas: {} })],
    ["no pack", (f) => delete f.newMembers.pack],
    ["rooms that are a text", (f) => (f.newMembers.rooms = "all")],
  ])("with %s lets nobody in", async (_what, damage) => {
    const o = await connectedOffice(["Anna"]);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["staff"] });
    const path = join(o.srv.stateRoot, "company-sign-in/settings.json");
    const good = readFileSync(path, "utf8");
    const file = JSON.parse(good) as File;
    damage(file);
    let srv = (fx.server = await o.srv.restart({
      beforeBoot: () => writeFileSync(path, JSON.stringify(file)),
    }));
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(signedIn(o.sessions.Anna)).toBeNull();
    const b = new Browser(srv);
    expect((await b.get("/auth/company")).status).not.toBe(303);

    // The same file without the damage lets them in.
    srv = fx.server = await srv.restart({
      beforeBoot: () => writeFileSync(path, good),
    });
    expect(signedIn(o.sessions.Anna)).toBe("Anna");
  });

  // The other files that store a level: member-level-chats.test.ts.
  it("of an earlier version with the old Work with agents gives the new one, once; a Custom level stays", async () => {
    const { areas: now, agentCeiling } = MEMBER_PACK_PRESETS.workWithAgents;
    const { logs: _logs, ...areas } = now;
    const old: MemberPack = { areas, agentCeiling };
    const level: MemberPack = {
      areas: { ...areas, logs: "read" },
      agentCeiling,
    };
    const custom: MemberPack = { ...old, agentCeiling: "chat" };
    const { srv: before, owner } = await shownOffice();
    await putSettings(before, owner, requestOf(newProvider()));
    await chooseAccess(before, owner, { allowedGroups: ["staff"] });
    const path = join(before.stateRoot, "company-sign-in/settings.json");
    const loadedWith = async (srv: TestServer, pack: MemberPack) => {
      const next = (fx.server = await srv.restart({
        beforeBoot: () => {
          const { packVersion: _v, ...file } = JSON.parse(
            readFileSync(path, "utf8"),
          ) as File;
          file.newMembers.pack = pack;
          writeFileSync(path, JSON.stringify(file));
        },
      }));
      return [next, (await settings(next, owner)).access] as const;
    };
    const given = (pack: MemberPack) => ({
      allowedGroups: ["staff"],
      newMembers: { rooms: [], pack },
    });
    let [srv, access] = await loadedWith(before, custom);
    expect(access).toMatchObject(given(custom));
    [srv, access] = await loadedWith(srv, old);
    expect(access).toMatchObject(given(level));
    expect(JSON.stringify(access)).not.toContain("packVersion");

    // An owner takes the chats out again: that is their own list.
    await chooseAccess(srv, owner, { newMembers: { rooms: [], pack: old } });
    srv = fx.server = await srv.restart();
    const kept = (await settings(srv, owner)).access.newMembers.pack;
    expect(kept).toEqual(old);
  });

  it("of an earlier version, with the switch off, loads with no choice", async () => {
    const { srv: before, owner } = await shownOffice();
    await putSettings(before, owner, requestOf(newProvider()));
    const path = join(before.stateRoot, "company-sign-in/settings.json");
    const {
      groups: _g,
      autoMembers: _a,
      newMembers: _n,
      testedTooMany: _t,
      ...old
    } = JSON.parse(readFileSync(path, "utf8")) as File;
    const srv = (fx.server = await before.restart({
      beforeBoot: () => writeFileSync(path, JSON.stringify(old)),
    }));
    const now = await settings(srv, owner);
    expect(now.draft?.issuer).toBe(OKTA);
    expect(now.access).toMatchObject({ chosen: false, autoMembers: true });
    // That "on" is a start value of the page. It makes nobody a member before an
    // owner chose who may come in.
    const stored = loadCompanySignIn() as CompanySignInSettings;
    expect(rulesFor(nextProvider(stored))).toMatchObject({
      autoMembers: false,
    });
  });
});
