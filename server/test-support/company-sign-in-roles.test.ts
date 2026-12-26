// Company sign-in, the owners group and the roles in the office (task ab6183d8,
// part 3), in the real office.
//
// What this freezes:
//   - a check or a sign-in gives the role exactly as a change by hand does, once,
//     with one line in the audit log;
//   - whatever happens at the provider, one owner stays who can come in, and the
//     owners hear about it;
//   - a role that the group decides is not changed by hand;
//   - a role that cannot be saved costs no check, and what follows a change
//     costs no sign-in.
//
// Every order of the checks, the sign-ins and the changes by hand is in
// formal/company-sign-in/groups.test.ts. When the card opens is in
// company-sign-in/owner-cards.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, rmdirSync } from "fs";
import { join } from "path";
import { officeAuditStore } from "../audit-store.ts";
import { companyStep, listActiveSessionsForUserId } from "../auth.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { setRoleWriter } from "../company-sign-in/group-roles.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import {
  createMember,
  getUserById,
  getUserByName,
  updateUserById,
} from "../users.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import {
  Browser,
  account,
  adminSession,
  api,
  bringAccount,
  chooseAccess,
  code,
  confirmOffer,
  connect,
  connectedOffice,
  fx,
  idOf,
  offered,
  putEnabled,
  resetCompanyFixture,
  settings,
  signedIn,
  staff,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import type { TestServer } from "./harness.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const BOSS = "boss";
const role = (name: string) => getUserByName(name)?.role;
const patch = (srv: TestServer, session: string, name: string, body: unknown) =>
  api(srv, `/api/users/${name}`, { method: "PATCH", session, body });

// Owner Morgan, signed in and with no company account, and `names`, connected.
// Each is in "staff"; "boss" is the owners group, and nobody is in it.
async function officeWith(names: string[]) {
  const o = await connectedOffice(names);
  startOfficeCompanyChecks();
  const inBoss = (name: string, yes = true) => {
    o.people[name].claims!.groups = yes ? ["staff", BOSS] : ["staff"];
  };
  // Morgan is one more person of the provider.
  const connectMorgan = async () => {
    o.p.person = o.people.Morgan = staff("morgan");
    await connect(o.srv, o.owner.rawSessionId, "Morgan", o.p);
  };
  const setGroup = () => chooseAccess(o.srv, o.owner, { ownersGroup: BOSS });
  return {
    ...o,
    morgan: o.owner.rawSessionId,
    inBoss,
    connectMorgan,
    setGroup,
  };
}
type Office = Awaited<ReturnType<typeof officeWith>>;

const roleLines = () =>
  officeAuditStore()
    .list({ operation: "companyAccount.role", limit: 50 })
    .items.sort((a, b) => a.sequence - b.sequence)
    .map((e) => [
      e.actor.kind,
      e.targets.map((id) => getUserById(id)?.name).join(),
      e.companyRole,
    ]);
const line = (name: string, to: "owner" | "member") => [
  "company_sign_in",
  name,
  to,
];

// No write of the member records works until the answer is called.
function blockUsers(srv: TestServer): () => void {
  const inTheWay = join(srv.stateRoot, "users.json.tmp");
  mkdirSync(inTheWay);
  return () => rmdirSync(inTheWay);
}

async function signIn({ srv, p, people }: Office, name: string) {
  p.person = people[name];
  const b = new Browser(srv);
  await b.signIn(p);
  return b;
}

// What the open page of `session` hears about the role of a member.
async function rolesHeard(srv: TestServer, session: string, name: string) {
  const socket = await srv.connectWs(session);
  await socket.waitFor("session_context");
  return () =>
    (
      socket.messages as {
        type: string;
        user?: { name: string; role: string };
      }[]
    )
      .filter((m) => m.type === "user_updated" && m.user?.name === name)
      .map((m) => m.user!.role);
}

describe("a check", () => {
  it("gives and takes the role as a change by hand does, once each, and signs nobody out", async () => {
    const o = await officeWith(["Anna", "Bo"]);
    // Cleo has no company account: the owner changes her by hand.
    await o.srv.seedMember("Cleo");
    const room = o.srv.agentManager.getRooms()[0].id;
    const other = o.srv.agentManager.createRoom("Other");
    for (const name of ["Anna", "Cleo"]) {
      const r = await patch(o.srv, o.morgan, name, { allowedRooms: [room] });
      expect(r.status).toBe(200);
    }
    const heard = await rolesHeard(o.srv, o.sessions.Bo, "Anna");
    const rights = (name: string) => {
      const { role, allowedRooms, pack, notifRooms, pushRooms } =
        getUserByName(name)!;
      return { role, allowedRooms, pack, notifRooms, pushRooms };
    };
    await o.setGroup();

    for (const to of ["owner", "member"] as const) {
      o.inBoss("Anna", to === "owner");
      await turnAfter(16);
      const r = await patch(o.srv, o.morgan, "Cleo", { role: to });
      expect(r.status).toBe(200);
      expect(rights("Anna").role).toBe(to);
      expect(rights("Anna")).toEqual(rights("Cleo"));
      // An owner reaches each room, and what they chose there ends with that.
      for (const name of to === "owner" ? ["Anna", "Cleo"] : [])
        updateUserById(idOf(name), { notifRooms: [other], pushRooms: [other] });
      await turnAfter(16);
    }
    expect(roleLines()).toEqual([
      line("Anna", "owner"),
      line("Anna", "member"),
    ]);
    await until(() => heard().length >= 2);
    expect(heard()).toEqual(["owner", "member"]);
    expect(signedIn(o.sessions.Anna)).toBe("Anna");
  });

  it("stays good when the role cannot be saved, and the next one gives it", async () => {
    const o = await officeWith(["Anna"]);
    await o.setGroup();
    o.inBoss("Anna");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const unblock = blockUsers(o.srv);
    try {
      await turnAfter(16);
      expect(errors.mock.calls.length).toBeGreaterThan(0);
    } finally {
      unblock();
      errors.mockRestore();
    }
    expect([role("Anna"), roleLines()]).toEqual(["member", []]);
    // The answer of the provider was good: no hold 24 hours after the one
    // before it.
    o.p.faults = { down: "all" };
    await turnAfter(24 * 60 - 5);
    expect(companyStanding(idOf("Anna"))).toBe("open");
    o.p.faults = {};
    await turnAfter(16);
    expect([role("Anna"), roleLines()]).toEqual([
      "owner",
      [line("Anna", "owner")],
    ]);
  });
});

describe("a sign-in", () => {
  it("gives and takes the role before the person is in", async () => {
    const o = await officeWith(["Anna", "Bo"]);
    await o.setGroup();
    const heard = await rolesHeard(o.srv, o.sessions.Bo, "Anna");
    for (const to of ["owner", "member"] as const) {
      o.inBoss("Anna", to === "owner");
      const b = await signIn(o, "Anna");
      expect([b.user(), role("Anna")]).toEqual(["Anna", to]);
    }
    expect(roleLines()).toEqual([
      line("Anna", "owner"),
      line("Anna", "member"),
    ]);
    // The pages that are open hear it as after a change by hand.
    await until(() => heard().length >= 2);
    expect(heard()).toEqual(["owner", "member"]);
  });

  it("lets nobody in with a role that could not be saved", async () => {
    const o = await officeWith(["Anna", "Olga"]);
    await patch(o.srv, o.morgan, "Olga", { role: "owner" });
    await o.setGroup();
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const unblock = blockUsers(o.srv);
    try {
      expect((await signIn(o, "Olga")).user()).toBeNull();
      expect([role("Olga"), roleLines()]).toEqual(["owner", []]);
      // Anna's role does not change, so nothing is in her way.
      expect((await signIn(o, "Anna")).user()).toBe("Anna");
    } finally {
      unblock();
      errors.mockRestore();
    }
    expect((await account(o.srv, o.morgan, "Olga")).connected).toBe(true);
    expect((await signIn(o, "Olga")).user()).toBe("Olga");
    expect([role("Olga"), roleLines()]).toEqual([
      "member",
      [line("Olga", "member")],
    ]);
  });
});

it("what follows a change can fail, and the sign-in and the check are good", async () => {
  const o = await officeWith(["Anna", "Bo"]);
  await o.setGroup();
  let followed = 0;
  setRoleWriter((userId, to) => {
    expect(updateUserById(userId, { role: to }).ok).toBe(true);
    return () => {
      followed++;
      throw new Error("fixture: what follows");
    };
  });
  o.inBoss("Anna");
  o.inBoss("Bo");
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await signIn(o, "Anna")).user()).toBe("Anna");
    await turnAfter(16);
  } finally {
    errors.mockRestore();
  }
  expect([role("Anna"), role("Bo"), followed]).toEqual(["owner", "owner", 2]);
});

// ---- The last owner ----

describe("the last owner who can come in", () => {
  // Morgan is out of the owners group. The other owner, Omar, is...
  const others: [string, (o: Office) => Promise<void>, "owner" | "member"][] = [
    [
      "signed in, with no company account",
      async (o) => {
        await o.srv.seedMember("Omar");
        await patch(o.srv, o.morgan, "Omar", { role: "owner" });
      },
      "member",
    ],
    [
      "signed out, with the mark",
      async (o) => {
        expect(createMember("Omar", { role: "owner" }).ok).toBe(true);
        await signOut(o.srv, await adminSession(o.srv, "Omar"));
      },
      "member",
    ],
    [
      "signed out, and the provider lets them in",
      async (o) => {
        o.people.Omar = staff("omar");
        o.inBoss("Omar");
        const { rawSessionId } = await o.srv.seedMember("Omar");
        o.p.person = o.people.Omar;
        await connect(o.srv, rawSessionId, "Omar", o.p);
        await patch(o.srv, o.morgan, "Omar", { role: "owner" });
        await signOut(o.srv, rawSessionId);
      },
      "member",
    ],
    [
      "waiting for a first sign-in link",
      async () => {
        expect(createMember("Omar", { role: "owner" }).ok).toBe(true);
      },
      "owner",
    ],
  ];
  const signOut = async (srv: TestServer, rawSessionId: string) => {
    await srv.http("/auth/logout", { method: "POST", rawSessionId });
    expect(signedIn(rawSessionId)).toBeNull();
    expect(listActiveSessionsForUserId(idOf("Omar"))).toEqual([]);
  };

  it.each(others)("another owner is %s", async (_who, makeOmar, morgan) => {
    const o = await officeWith([]);
    await o.connectMorgan();
    await makeOmar(o);
    expect([role("Omar"), companyStanding(idOf("Omar"))]).toEqual([
      "owner",
      "open",
    ]);
    await o.setGroup();
    await turnAfter(16);
    expect(role("Morgan")).toBe(morgan);
    // Omar decided nothing about himself: he is an owner still.
    expect(role("Omar")).toBe("owner");
  });

  it("stays when all of them leave the group together, and the owners hear it until somebody else can come in", async () => {
    const o = await officeWith(["Olga", "Anna"]);
    await o.connectMorgan();
    o.inBoss("Olga");
    o.inBoss("Morgan");
    await o.setGroup();
    await turnAfter(16);
    expect([role("Olga"), role("Morgan")]).toEqual(["owner", "owner"]);
    expect((await settings(o.srv, o.owner)).keptOwner).toBeNull();

    o.inBoss("Olga", false);
    o.inBoss("Morgan", false);
    await turnAfter(16);
    const left = ["Olga", "Morgan"].filter((name) => role(name) === "owner");
    expect(left).toHaveLength(1);
    const session = { Olga: o.sessions.Olga, Morgan: o.morgan }[left[0]]!;
    const page = () => settings(o.srv, { ...o.owner, rawSessionId: session });
    expect((await page()).keptOwner).toBe(left[0]);
    const [card, ...more] = await cards(o.srv, session);
    expect(more).toEqual([]);
    // Quiet, not the list of the paused, and it names nobody.
    expect(card.priority).toBe("P2");
    expect([card.page, card.companyPausedCard]).toEqual([undefined, undefined]);
    expect(card.prompt).not.toContain(left[0]);

    // A restart knows no groups, and that is no news: the card stays.
    const srv = (fx.server = await o.srv.restart());
    startOfficeCompanyChecks();
    await turnAfter(0);
    expect((await cards(srv, session)).map((a) => a.id)).toEqual([card.id]);

    o.inBoss("Anna");
    await turnAfter(16);
    await turnAfter(16);
    expect([role("Anna"), role(left[0])]).toEqual(["owner", "member"]);
    const anna = { ...o.owner, rawSessionId: o.sessions.Anna };
    expect((await settings(srv, anna)).keptOwner).toBeNull();
    expect(await cards(srv, session)).toEqual([]);
    expect(await cards(srv, o.sessions.Anna)).toEqual([]);
  });

  it("is no news any more when the switch is off, or their account is gone", async () => {
    for (const end of ["off", "disconnect"]) {
      const o = await officeWith([]);
      await o.connectMorgan();
      await o.setGroup();
      await turnAfter(16);
      expect((await settings(o.srv, o.owner)).keptOwner).toBe("Morgan");
      expect(await cards(o.srv, o.morgan)).toHaveLength(1);
      const r =
        end === "off"
          ? await putEnabled(o.srv, o.owner, false)
          : await api(o.srv, "/api/users/Morgan/company-account", {
              method: "DELETE",
              session: o.morgan,
            });
      expect([end, r.status < 300]).toEqual([end, true]);
      await turnAfter(16);
      expect((await settings(o.srv, o.owner)).keptOwner).toBeNull();
      expect([end, await cards(o.srv, o.morgan)]).toEqual([end, []]);
      await resetCompanyFixture();
    }
  });

  // They become a member at their next check, as anybody else.
  it("is not an owner who waits only for the next check", async () => {
    const o = await officeWith(["Olga"]);
    await patch(o.srv, o.morgan, "Olga", { role: "owner" });
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["staff"] });
    await turnAfter(16);
    // The office knows Olga's groups now.
    await o.setGroup();
    expect(role("Olga")).toBe("owner");
    expect((await settings(o.srv, o.owner)).keptOwner).toBeNull();
    await turnAfter(16);
    expect(role("Olga")).toBe("member");
  });
});

async function cards(
  srv: TestServer,
  session: string,
): Promise<AskMemberWire[]> {
  const r = await srv.http("/api/asks", { rawSessionId: session });
  expect(r.status).toBe(200);
  return ((await r.json()) as AskMemberWire[]).filter(
    (a) => a.office?.feature === "company-sign-in",
  );
}

// ---- By hand ----

describe("a change by hand", () => {
  // The role by hand, and what the member's page says about it.
  async function byHand({ srv, morgan }: Office, name: string, to: string) {
    const { roleByGroup } = await account(srv, morgan, name);
    const r = await patch(srv, morgan, name, { role: to });
    return [name, r.status, code(r), roleByGroup];
  }
  const refused = (name: string) => [name, 409, "role_by_group", true];
  const done = (name: string) => [name, 200, undefined, false];

  it("is refused for each member whose role the group decides, and for nobody else", async () => {
    const o = await officeWith(["Anna", "Bea", "Dan", "Olga"]);
    o.inBoss("Olga");
    await o.setGroup();
    // Bea is refused: no check decides about her.
    o.p.endRefreshTokensOf("bea");
    await turnAfter(16);
    expect(companyStanding(idOf("Bea"))).toBe("refused");
    // The mark takes Dan's account.
    await adminSession(o.srv, "Dan");
    await o.srv.seedMember("Cleo");

    expect(await byHand(o, "Anna", "owner")).toEqual(refused("Anna"));
    expect(await byHand(o, "Olga", "member")).toEqual(refused("Olga"));
    expect([role("Anna"), role("Olga")]).toEqual(["member", "owner"]);
    for (const name of ["Bea", "Dan", "Cleo"])
      expect(await byHand(o, name, "owner")).toEqual(done(name));

    // With no owners group, or the switch off, an owner decides again.
    await chooseAccess(o.srv, o.owner, { ownersGroup: null });
    expect(await byHand(o, "Anna", "owner")).toEqual(done("Anna"));
    await o.setGroup();
    expect(await byHand(o, "Anna", "member")).toEqual(refused("Anna"));
    expect((await putEnabled(o.srv, o.owner, false)).status).toBe(200);
    expect(await byHand(o, "Anna", "member")).toEqual(done("Anna"));
    // None of it was the group.
    expect(roleLines()).toEqual([line("Olga", "owner")]);
  });

  it("of something else passes, also with the role that the member has", async () => {
    const o = await officeWith(["Anna"]);
    await o.setGroup();
    const room = o.srv.agentManager.getRooms()[0].id;
    const r = await patch(o.srv, o.morgan, "Anna", {
      role: "member",
      name: "Anna Kim",
      allowedRooms: [room],
    });
    expect(r.status).toBe(200);
    expect(getUserByName("Anna Kim")?.allowedRooms).toEqual([room]);
  });

  it("that waited for a sign-in to end asks again who decides", async () => {
    const o = await officeWith(["Olga"]);
    await patch(o.srv, o.morgan, "Olga", { role: "owner" });
    // The step of somebody's sign-in, which a demote waits for.
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    const step = companyStep(() => ended);
    const demote = patch(o.srv, o.morgan, "Olga", { role: "member" });
    // The office saves this one without a wait.
    await o.setGroup();
    end();
    await step;
    const r = await demote;
    expect([r.status, code(r)]).toEqual([409, "role_by_group"]);
    expect(role("Olga")).toBe("owner");
  });
});

// The page of a member asks who decides the role only in such an office, and
// keeps the place of the answer.
describe("the open pages", () => {
  it("of the owners hear when an owners group is live, and when it is not", async () => {
    const o = await officeWith(["Anna"]);
    type Context = { type: string; context: { companyOwnersGroup?: boolean } };
    const hears = async (session: string) => {
      const socket = await o.srv.connectWs(session);
      await socket.waitFor("session_context");
      const last = () =>
        (socket.messages as Context[])
          .filter((m) => m.type === "session_context")
          .at(-1)!.context.companyOwnersGroup;
      return { last, close: () => socket.close() };
    };
    const morgan = await hears(o.morgan);
    const anna = await hears(o.sessions.Anna);
    const says = async (want: true | undefined) => {
      await until(() => morgan.last() === want);
      expect(morgan.last()).toBe(want);
      const fresh = await hears(o.morgan);
      expect(fresh.last()).toBe(want);
      fresh.close();
      // It is no business of a member.
      expect(anna.last()).toBeUndefined();
    };
    await says(undefined);
    await o.setGroup();
    await says(true);
    await putEnabled(o.srv, o.owner, false);
    await says(undefined);
    await putEnabled(o.srv, o.owner, true);
    await says(true);
    await chooseAccess(o.srv, o.owner, { ownersGroup: null });
    await says(undefined);
    morgan.close();
    anna.close();
  });
});

// ---- Connect ----

describe("the page that connects an account", () => {
  const losesOwner = async (o: Office, name: string, session: string) => {
    o.p.person = o.people[name];
    await bringAccount(o.srv, session, name, o.p);
    const offer = await offered(o.srv, session, name);
    return { id: offer?.id, loses: offer?.losesOwner };
  };

  it("tells an owner who is out of the owners group that they lose the role, and the click alone takes it from nobody", async () => {
    const o = await officeWith([]);
    const made: Record<string, string> = {};
    for (const [name, to] of [
      ["Olga", "owner"],
      ["Omar", "owner"],
      ["Mia", "member"],
    ] as const) {
      made[name] = (await o.srv.seedMember(name)).rawSessionId;
      o.people[name] = staff(name.toLowerCase());
      await patch(o.srv, o.morgan, name, { role: to });
    }
    o.inBoss("Omar");
    expect((await losesOwner(o, "Olga", made.Olga)).loses).toBe(false);
    await o.setGroup();
    expect((await losesOwner(o, "Omar", made.Omar)).loses).toBe(false);
    expect((await losesOwner(o, "Mia", made.Mia)).loses).toBe(false);
    const { id, loses } = await losesOwner(o, "Olga", made.Olga);
    expect(loses).toBe(true);
    await confirmOffer(o.srv, made.Olga, "Olga", id);
    expect(role("Olga")).toBe("owner");
    await turnAfter(16);
    expect(role("Olga")).toBe("member");
  });

  it("says nothing to the last owner: they keep the role", async () => {
    const o = await officeWith([]);
    await o.setGroup();
    o.people.Morgan = staff("morgan");
    expect((await losesOwner(o, "Morgan", o.morgan)).loses).toBe(false);
  });
});
