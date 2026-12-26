// Company sign-in, the first sign-in that makes a member (task ab6183d8, part
// 3), in the real office, with a real HTTP seat service where seats count.
//
// What this freezes:
//   - a new person comes in as a member with exactly what the owners chose, and
//     as an owner when the owners group has them;
//   - nobody is made of a person whom the owners must look at first;
//   - the answer of the seat service can take a while: everything is read again
//     in the step that makes the member, and a seat for nobody goes back;
//   - a write that fails leaves nobody behind who has no account.
//
// Every order of the sign-ins and the seat answers is in
// formal/company-sign-in/people.test.ts, the names in
// company-sign-in/new-member.test.ts, and how long a refusal of a seat lasts in
// company-sign-in/seats.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { setRoleWriter } from "../company-sign-in/group-roles.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import { lockOfficeNow } from "../office-lock-gate.ts";
import { listRemovedMembers } from "../removed-members.ts";
import { createMember, getUserByName } from "../users.ts";
import { MEMBER_PACK_PRESETS } from "../../shared/pack-fit.ts";
import {
  Browser,
  GOOGLE,
  account,
  api,
  chooseAccess,
  connect,
  fx,
  idOf,
  newProvider,
  officePath,
  putEnabled,
  settings,
  shownOffice,
  storedFiles,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { confirmedMember, setEmail } from "./email-sign-in-fixture.ts";
import { ANSWER, ok, refuse } from "./fake-seat-service.ts";
import {
  block,
  cards,
  comes,
  given,
  lines,
  names,
  openOffice,
  type Office,
  pageOf,
  person,
  resetNewPeople,
  seatCalls,
  seatGoesBack,
  service,
  slowSeats,
} from "./new-people-fixture.ts";
import type { TestPerson } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetNewPeople);

const { workWithAgents: SMALL } = MEMBER_PACK_PRESETS;

describe("a new person", () => {
  it("comes in as a member with what the owners chose, once", async () => {
    const o = await openOffice();
    const room = o.srv.agentManager.createRoom("Welcome");
    const closed = o.srv.agentManager.createRoom("Closed");
    const open = { rooms: [room, closed], pack: SMALL };
    await chooseAccess(o.srv, o.owner, { newMembers: open });
    await api(o.srv, `/api/rooms/${closed}`, {
      method: "DELETE",
      session: o.session,
    });
    const socket = await o.srv.connectWs(o.session);
    await socket.waitFor("session_context");
    const listed = () =>
      (socket.messages as { type: string; users?: { name: string }[] }[]).some(
        (m) =>
          m.type === "users_list" &&
          m.users?.some((u) => u.name === "Anna Kim"),
      );

    const anna = person("Anna Kim");
    o.p.person = anna;
    const b = new Browser(o.srv);
    const res = await b.signIn(o.p, "/agents?x=1");
    expect(officePath(res.headers.get("location"))).toBe("/agents?x=1");
    expect(b.user()).toBe("Anna Kim");
    const made = getUserByName("Anna Kim")!;
    expect(given(made)).toEqual({
      role: "member",
      allowedRooms: [room],
      pack: SMALL,
      notifRooms: [room],
    });
    expect(made.pendingSignIn).toBeUndefined();
    expect(await account(o.srv, o.session, "Anna Kim")).toMatchObject({
      connected: true,
      email: anna.email,
    });
    // The provider confirmed the address, so it finds her at another provider.
    expect(getMemberEmail(made.id)).toMatchObject({ email: anna.email });
    expect(getMemberEmail(made.id)?.confirmedAt).toBeNumber();
    expect(lines("companyAccount.newMember")).toEqual([
      ["company_sign_in", "companyAccount.newMember", "Anna Kim"],
    ]);
    expect(lines("companyAccount.role")).toEqual([]);
    await until(listed);
    socket.close();

    // The next time, also with another name there, she is the same member.
    const again = await comes(o, { ...anna, name: "Anna Lee" });
    expect(again.user).toBe("Anna Kim");
    expect(names()).toEqual(["Anna Kim", "Morgan"]);
    // Her checks go on as everybody's.
    o.p.endRefreshTokensOf(anna.sub);
    await turnAfter(16);
    expect(again.b.user()).toBeNull();
  });

  it("of the owners group is an owner as one whom an owner made, and brings back nothing when they leave it", async () => {
    const o = await openOffice({ ownersGroup: "boss" });
    const room = o.srv.agentManager.createRoom("Welcome");
    await chooseAccess(o.srv, o.owner, {
      newMembers: { rooms: [room], pack: SMALL },
    });
    const olga = person("Olga");
    olga.claims!.groups = ["boss"];
    expect((await comes(o, olga)).user).toBe("Olga");
    const r = await api(o.srv, "/api/users", {
      method: "POST",
      session: o.session,
      body: { name: "Omar", role: "owner" },
    });
    expect(r.status).toBe(201);
    expect(getUserByName("Olga")?.role).toBe("owner");
    expect(given(getUserByName("Olga")!)).toEqual(
      given(getUserByName("Omar")!),
    );
    expect(getUserByName("Olga")!.notifRooms).toContain(room);
    expect([
      ...lines("companyAccount.newMember"),
      ...lines("companyAccount.role"),
    ]).toEqual([
      ["company_sign_in", "companyAccount.newMember", "Olga"],
      ["company_sign_in", "companyAccount.role", "Olga"],
    ]);
    olga.claims!.groups = [];
    await turnAfter(16);
    expect(given(getUserByName("Olga")!)).toMatchObject({
      role: "member",
      allowedRooms: [],
    });
  });

  // An address that is not surely theirs must never open another member.
  it.each<[string, (o: Office) => Promise<TestPerson>]>([
    [
      "the provider does not confirm",
      async () => {
        const anna = person("Anna");
        anna.claims!.email_verified = false;
        return anna;
      },
    ],
    [
      "waits for the click of another member",
      async (o) => {
        await o.srv.seedMember("Bo");
        await setEmail(o.srv, o.owner, "Bo", "anna@acme.example");
        expect(getMemberEmail(idOf("Bo"))?.confirmedAt).toBeNull();
        return person("Anna");
      },
    ],
  ])("comes in without an address that %s", async (_what, who) => {
    const o = await openOffice();
    const before = await who(o);
    expect((await comes(o, before)).user).toBe("Anna");
    expect(getMemberEmail(idOf("Anna"))).toBeNull();
    if (getUserByName("Bo"))
      expect(getMemberEmail(idOf("Bo"))?.email).toBe("anna@acme.example");
  });
});

describe("the owners look first", () => {
  const remove = async (o: Office, name: string) => {
    const r = await api(o.srv, `/api/users/${name}`, {
      method: "DELETE",
      session: o.session,
    });
    expect(r.status).toBeLessThan(300);
  };
  const cases: [string, (o: Office) => Promise<TestPerson>][] = [
    [
      "when they turned new members off",
      async (o) => {
        await chooseAccess(o.srv, o.owner, { autoMembers: false });
        return person("Anna");
      },
    ],
    [
      "at the name of a member, in any writing",
      async (o) => {
        await o.srv.seedMember("Anna Kim");
        return person("ANNA,  Kim");
      },
    ],
    [
      "at the name of a removed member",
      async (o) => {
        await o.srv.seedMember("Anna");
        await remove(o, "Anna");
        return person("Anna");
      },
    ],
    [
      "at the address of a member who is connected",
      async (o) => {
        const { session } = await confirmedMember(
          o.srv,
          o.owner,
          "Bo",
          "bo@acme.example",
        );
        o.p.person = person("Bo", { email: "bo.other@acme.example" });
        await connect(o.srv, session, "Bo", o.p);
        return person("Anna", { email: "bo@acme.example" });
      },
    ],
    [
      "at a person whom an owner removed, with another name now",
      async (o) => {
        const anna = person("Anna");
        expect((await comes(o, anna)).user).toBe("Anna");
        await remove(o, "Anna");
        return { ...anna, name: "Ann", email: "ann@acme.example" };
      },
    ],
    [
      "at a person whose name the office cannot use",
      async () => ({ ...person("x"), name: "🙂", email: "+@acme.example" }),
    ],
  ];
  it.each(cases)("%s", async (_when, prepare) => {
    const o = await openOffice({}, { seats: true });
    const who = await prepare(o);
    const before = names();
    service!.calls.length = 0;
    const { res, user, page } = await comes(o, who);
    expect([res.status, page, user]).toEqual([403, "waiting", null]);
    expect(names()).toEqual(before);
    // Nobody asked for a seat.
    expect(service!.calls.filter((c) => c.body.add)).toEqual([]);
  });

  it("nobody comes in whom the allowed groups do not have", async () => {
    const o = await openOffice({ allowedGroups: ["staff"] });
    const anna = person("Anna");
    anna.claims!.groups = ["guests"];
    const { page, user } = await comes(o, anna);
    expect([page, user, names()]).toEqual(["notAllowed", null, ["Morgan"]]);
  });
});

// ---- Seats ----

describe("the seat of a new person", () => {
  // The person is at the seat service.
  async function waits(o: Office, who: TestPerson) {
    const asked = seatCalls().length;
    const coming = comes(o, who);
    await until(() => seatCalls().length > asked);
    return coming;
  }

  it("is asked for once, before they are a member", async () => {
    const o = await openOffice({}, { seats: true });
    const then: [number, string[]][] = [];
    service!.respond((call) => {
      then.push([call.body.members, names()]);
      return ok();
    });
    expect((await comes(o, person("Anna"))).user).toBe("Anna");
    expect(then).toEqual([[2, ["Morgan"]]]);
    await comes(o, person("Anna"));
    expect(seatCalls()).toEqual([true]);
  });

  const meanwhile: [
    string,
    (o: Office) => Promise<unknown> | void,
    ReturnType<typeof pageOf>,
  ][] = [
    [
      "an owner turned new members off",
      (o) => chooseAccess(o.srv, o.owner, { autoMembers: false }),
      "waiting",
    ],
    [
      "an owner made a member with that name",
      () => void createMember("Anna", { role: "member" }),
      "waiting",
    ],
    [
      "the allowed groups changed",
      (o) => chooseAccess(o.srv, o.owner, { allowedGroups: ["else"] }),
      "notAllowed",
    ],
    [
      "company sign-in was turned off",
      (o) => putEnabled(o.srv, o.owner, false),
      "changed",
    ],
    ["the office was locked for a move", () => lockOfficeNow(), "changed"],
  ];
  it.each(meanwhile)(
    "makes nobody and goes back when, while they wait, %s",
    async (_what, change, page) => {
      const o = await openOffice({}, { seats: true });
      const go = slowSeats();
      const coming = waits(o, person("Anna"));
      await until(() => seatCalls().length === 1);
      await change(o);
      const before = names();
      go();
      const got = await coming;
      expect([got.page, got.user]).toEqual([page, null]);
      expect(names()).toEqual(before);
      await seatGoesBack();
    },
  );

  it("is one for one person in two browsers", async () => {
    const o = await openOffice({}, { seats: true });
    const go = slowSeats();
    const first = comes(o, person("Anna"));
    await until(() => seatCalls().length === 1);
    const second = comes(o, person("Anna"));
    // Mostly both wait for a seat then. When the second one is slower, she is a
    // member by now, and asks for none: the end is the same.
    await until(() => o.p.seen("token").length === 2);
    await Bun.sleep(30);
    go();
    expect([(await first).user, (await second).user]).toEqual(["Anna", "Anna"]);
    expect(names()).toEqual(["Anna", "Morgan"]);
    await until(() => service!.calls.at(-1)!.body.members === 2);
  });

  it("keeps no member out while many wait for theirs", async () => {
    const o = await openOffice({}, { seats: true });
    const { rawSessionId } = await o.srv.seedMember("Mia");
    o.p.person = person("Mia");
    await connect(o.srv, rawSessionId, "Mia", o.p);
    const asked = o.p.seen("token").length;
    const go = slowSeats();
    const crowd = Array.from({ length: 21 }, (_, i) => person(`New ${i}`));
    const coming = [];
    for (const [i, who] of crowd.entries()) {
      coming.push(comes(o, who));
      await until(() => o.p.seen("token").length === asked + i + 1);
    }
    expect((await comes(o, person("Mia"))).user).toBe("Mia");
    go();
    const got = await Promise.all(coming);
    expect(got.map((g) => g.user)).toEqual(crowd.map((c) => c.name!));
  });

  it("is not asked for without a refresh token", async () => {
    const o = await openOffice({}, { seats: true });
    o.p.faults = { noRefreshToken: true };
    const { page, user } = await comes(o, person("Anna"));
    expect([page, user, names()]).toEqual(["setUp", null, ["Morgan"]]);
    expect(service!.calls).toEqual([]);
  });

  // Google gives one only at its consent page.
  it("waits for the consent page of Google", async () => {
    const google = newProvider(GOOGLE);
    const o = await openOffice({}, { seats: true, provider: google });
    google.faults = { refreshTokenOnlyWithConsent: true };
    const { b, res, user } = await comes(o, person("Anna"));
    expect([res.status, user, seatCalls()]).toEqual([303, null, []]);
    await b.get(b.back(google, res.headers.get("location")));
    expect([b.user(), seatCalls()]).toEqual(["Anna", [true]]);
  });

  it("that is refused makes nobody, and the owners hear it until one is free", async () => {
    const o = await openOffice({}, { seats: true });
    const full = { ...ANSWER, inUse: ANSWER.seats };
    service!.respond(() => refuse(409, { error: "seats_full", ...full }));
    const got = await comes(o, person("Anna"));
    expect([got.res.status, got.page, got.user]).toEqual([409, "noSeat", null]);
    expect(names()).toEqual(["Morgan"]);
    // Nothing goes back: no seat was taken.
    expect(seatCalls()).toEqual([true]);
    const [card, ...more] = await cards(o.srv, o.session);
    expect(more).toEqual([]);
    expect(card.priority).toBe("P2");
    expect([card.page, card.companyPausedCard]).toEqual([undefined, undefined]);
    expect(card.prompt).not.toContain("Anna");
    // The next one of the crowd is no news.
    await comes(o, person("Bo"));
    await turnAfter(1);
    expect((await cards(o.srv, o.session)).map((a) => a.id)).toEqual([card.id]);

    // A restart in between knows of no refusal, and that is no news either.
    const srv = (fx.server = await o.srv.restart());
    startOfficeCompanyChecks();
    await turnAfter(1);
    expect((await cards(srv, o.session)).map((a) => a.id)).toEqual([card.id]);

    service!.respond(() => ok());
    expect((await comes({ srv, p: o.p }, person("Anna"))).user).toBe("Anna");
    expect(await cards(srv, o.session)).toEqual([]);
  });

  it("refused for another reason has a page and a card of its own", async () => {
    const o = await openOffice({}, { seats: true });
    service!.respond(() => refuse(401, { error: "bad_secret" }));
    const got = await comes(o, person("Anna"));
    expect([got.res.status, got.page, got.user]).toEqual([
      409,
      "seatRefused",
      null,
    ]);
    const [other] = await cards(o.srv, o.session);
    service!.respond(() => refuse(409, { error: "seats_full" }));
    await comes(o, person("Anna"));
    expect(other.prompt).toBeTruthy();
    expect(names()).toEqual(["Morgan"]);
  });

  it("is not counted in an office without a contract, and the page of the owners says that there is one", async () => {
    const o = await openOffice({}, { seats: true });
    const hint = async () => (await settings(o.srv, o.owner)).enterpriseHint;
    expect(await hint()).toBe(false);
    await api(o.srv, "/api/office/enterprise", {
      method: "PUT",
      session: o.session,
      body: { enabled: false },
    });
    service!.calls.length = 0;
    expect(await hint()).toBe(true);
    expect((await comes(o, person("Anna"))).user).toBe("Anna");
    expect(service!.calls).toEqual([]);
  });

  it("is nothing on Hosted", async () => {
    const { srv, owner } = await shownOffice({
      publicUrl: false,
      server: { startServer: { installKind: "hosted" } },
    });
    expect((await settings(srv, owner)).enterpriseHint).toBe(false);
  });
});

// ---- A write that fails ----

describe("when the office cannot save", () => {
  const kept = (o: Office, sub: string) =>
    storedFiles(o.srv).filter(({ text }) =>
      [sub, ...o.p.refreshTokensOf(sub)].some((word) => text.includes(word)),
    );

  it.each([
    "users.json",
    "company-sign-in/refresh-tokens.json",
    "company-sign-in/links.json",
  ])("the person or their account, nothing of them stays: %s", async (file) => {
    const o = await openOffice({}, { seats: true });
    const end = block(o.srv, file);
    const got = await comes(o, person("Anna"));
    expect([got.res.status, got.page, got.user]).toEqual([
      500,
      "notSaved",
      null,
    ]);
    expect(names()).toEqual(["Morgan"]);
    expect(listRemovedMembers()).toEqual([]);
    expect(lines("companyAccount.newMember")).toEqual([]);
    end();
    // The seat went back.
    await until(() => service!.calls.at(-1)?.body.add === false);
    expect(service!.calls.at(-1)!.body.members).toBe(1);
    // Nor does a restart bring them.
    const srv = (fx.server = await o.srv.restart());
    expect(names()).toEqual(["Morgan"]);
    expect(kept({ ...o, srv }, "anna")).toEqual([]);
    expect((await comes({ srv, p: o.p }, person("Anna"))).user).toBe("Anna");
  });

  it.each(["role", "session"])(
    "their %s, they are a member, and the next sign-in is good",
    async (what) => {
      const o = await openOffice({ ownersGroup: "boss" });
      const anna = person("Anna");
      if (what === "role") anna.claims!.groups = ["boss"];
      const socket = await o.srv.connectWs(o.session);
      await socket.waitFor("session_context");
      const end =
        what === "session"
          ? block(o.srv, "sessions.json")
          : (setRoleWriter(() => {
              throw new Error("the disk is full");
            }),
            () => {});
      const got = await comes(o, anna);
      expect([got.page, got.user]).toEqual(["notSaved", null]);
      end();
      expect(names()).toEqual(["Anna", "Morgan"]);
      expect(lines("companyAccount.newMember")).toHaveLength(1);
      // The open pages have them.
      await until(() =>
        (
          socket.messages as { type: string; users?: { name: string }[] }[]
        ).some(
          (m) =>
            m.type === "users_list" && m.users?.some((u) => u.name === "Anna"),
        ),
      );
      socket.close();
      if (what === "role") anna.claims!.groups = [];
      expect((await comes(o, anna)).user).toBe("Anna");
      expect(names()).toEqual(["Anna", "Morgan"]);
    },
  );
});
