// Company sign-in, what an owner's click on a waiting person does (task
// ab6183d8, part 3), in the real office, with a real HTTP seat service where
// seats count.
//
// What this freezes:
//   - Connect, Restore and Create open nothing by themselves: the person signs
//     in at the provider first, and a refusal stays until then;
//   - a removed account comes back only by these clicks, and only to the member
//     that the owner saw;
//   - a page that shows something old changes nothing;
//   - nobody is left behind, and no seat is paid, for a click that failed.
//
// Who is on the list is in company-sign-in-list.test.ts, and the rules with
// every order of the steps are in formal/company-sign-in/people.test.ts. Zero
// LLM.

import { readFileSync } from "fs";
import { join } from "path";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { hashOf } from "../auth.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import {
  addressHash,
  confirmMemberEmail,
  getMemberEmail,
  setMemberEmail,
} from "../mail/member-emails.ts";
import { lockOfficeNow } from "../office-lock-gate.ts";
import { listRemovedMembers } from "../removed-members.ts";
import { createMember, getUserByName, setUserRoleById } from "../users.ts";
import { MEMBER_PACK_PRESETS } from "../../shared/pack-fit.ts";
import {
  account,
  anotherSession,
  api,
  chooseAccess,
  fx,
  heldTokens,
  idOf,
  later,
  putEnabled,
  signedIn,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { confirmedMember } from "./email-sign-in-fixture.ts";
import { ANSWER, refuse } from "./fake-seat-service.ts";
import {
  block,
  cards,
  click,
  comes,
  connected,
  given,
  lines,
  names,
  onlyOne,
  openOffice,
  type Office,
  person,
  purgeMember,
  removeMember,
  resetNewPeople,
  seatCalls,
  seatGoesBack,
  service,
  slowSeats,
  waiting,
} from "./new-people-fixture.ts";
import type { TestPerson } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetNewPeople);

const { workWithAgents: SMALL } = MEMBER_PACK_PRESETS;
const DECIDE = "companySignIn.decideWaiting";
const asking = (
  over: Parameters<typeof openOffice>[0] = {},
  opts: Parameters<typeof openOffice>[1] = {},
) => openOffice({ autoMembers: false, ...over }, opts);
const standing = (name: string) => companyStanding(idOf(name));
// The person tried, and this is their line.
async function tries(o: Office, who: TestPerson) {
  expect((await comes(o, who)).user).toBeNull();
  return onlyOne(o);
}
const disconnect = async (o: Office, name: string) => {
  const r = await api(o.srv, `/api/users/${name}/company-account`, {
    method: "DELETE",
    session: o.session,
  });
  expect(r.status).toBe(204);
};

// The caller is a member now, and another one owns the office.
function noOwner(): void {
  createMember("Olga", { role: "owner" });
  setUserRoleById(idOf("Morgan"), "member");
}

describe("Connect", () => {
  it("gives the account to the member, who is on hold until they sign in with it", async () => {
    const o = await asking();
    const { rawSessionId } = await o.srv.seedMember("Anna");
    const before = getUserByName("Anna")!;
    const anna = person("Anna", { sub: "anna.k" });
    const shown = await tries(o, anna);
    expect(await click(o, shown, "connect")).toEqual([200, undefined]);
    expect((await waiting(o)).people).toEqual([]);
    expect(await account(o.srv, o.session, "Anna")).toMatchObject({
      connected: true,
      email: anna.email,
    });
    expect(standing("Anna")).toBe("hold");
    expect(signedIn(rawSessionId)).toBeNull();
    expect(lines(DECIDE).map(([, ...rest]) => rest)).toEqual([
      [DECIDE, "Anna"],
    ]);

    expect((await comes(o, anna)).user).toBe("Anna");
    expect(standing("Anna")).toBe("open");
    // The session of before works again.
    expect(signedIn(rawSessionId)).toBe("Anna");
    expect(given(getUserByName("Anna")!)).toEqual(given(before));
    expect(names()).toEqual(["Anna", "Morgan"]);
  });

  it("ends no refusal: only the sign-in does", async () => {
    const o = await asking({ allowedGroups: ["staff"] });
    const old = person("Anna", { sub: "anna.old" });
    await connected(o, "Anna", old);
    // The groups refuse her, so the office keeps her refresh token.
    old.claims!.groups = ["guests"];
    await turnAfter(16);
    expect(standing("Anna")).toBe("refused");
    expect(heldTokens(o.srv, o.p, "anna.old")).toHaveLength(1);
    const next = person("Anna", { sub: "anna.new" });
    expect(await click(o, await tries(o, next), "connect")).toEqual([
      200,
      undefined,
    ]);
    expect(standing("Anna")).toBe("refused");
    expect(heldTokens(o.srv, o.p, "anna.old")).toEqual([]);
    expect((await comes(o, next)).user).toBe("Anna");
    expect(standing("Anna")).toBe("open");
    // The account of before opens her no more.
    old.claims!.groups = ["staff"];
    expect((await comes(o, old)).user).toBeNull();
  });

  it.each([false, true])(
    "ends the mark, and brings back the refusal that it covered: %s",
    async (refused) => {
      const o = await asking();
      await connected(o, "Anna", person("Anna", { sub: "anna.old" }));
      if (refused) {
        o.p.endRefreshTokensOf("anna.old");
        await turnAfter(16);
        expect(standing("Anna")).toBe("refused");
      }
      const mark = await api(o.srv, "/api/users/Anna/company-account/mark", {
        method: "PUT",
        session: o.session,
      });
      expect(mark.status).toBe(204);
      const session = await anotherSession("Anna");
      expect(signedIn(session)).toBe("Anna");
      const next = person("Anna", { sub: "anna.new" });
      expect(await click(o, await tries(o, next), "connect")).toEqual([
        200,
        undefined,
      ]);
      expect(standing("Anna")).toBe(refused ? "refused" : "hold");
      expect((await account(o.srv, o.session, "Anna")).marked).toBeNull();
      expect(signedIn(session)).toBeNull();
      // With no turn of the check: the click itself ended what she had.
      const stored = readFileSync(
        join(o.srv.stateRoot, "sessions.json"),
        "utf8",
      ).includes(hashOf(session));
      expect(stored).toBe(!refused);
      expect((await comes(o, next)).user).toBe("Anna");
      expect(signedIn(session)).toBe(refused ? null : "Anna");
    },
  );

  it("takes an account of a person who was removed long ago to the member they are now", async () => {
    const o = await asking();
    const anna = person("Anna");
    await connected(o, "Anna", anna);
    await purgeMember(o, await removeMember(o, "Anna"));
    await o.srv.seedMember("Anna");
    expect(await click(o, await tries(o, anna), "connect")).toEqual([
      200,
      undefined,
    ]);
    expect((await comes(o, anna)).user).toBe("Anna");
    // For good: it is on the list of the removed no more.
    await disconnect(o, "Anna");
    const again = await tries(o, anna);
    expect(again).toMatchObject({ why: "same-name" });
    // The click took her off the list, also when the account goes again.
    expect(await click(o, again, "connect")).toEqual([200, undefined]);
    await disconnect(o, "Anna");
    expect((await waiting(o)).people).toEqual([]);
  });
});

describe("Restore", () => {
  it("brings the member back with their agents, on hold until they sign in", async () => {
    const o = await asking();
    const anna = person("Anna");
    const old = await connected(o, "Anna", anna);
    const agent = await o.srv.agentManager.spawn(
      "Helper",
      o.srv.workDir,
      "default",
      undefined,
      undefined,
      o.srv.agentManager.getRooms()[0].id,
      undefined,
      undefined,
      undefined,
      "Anna",
      "codex",
    );
    const id = await removeMember(o, "Anna");
    const manager = () => o.srv.agentManager.getAgent(agent!.id)?.userId;
    expect(manager()).toBe(idOf("Morgan"));
    expect(await click(o, await tries(o, anna), "restore")).toEqual([
      200,
      undefined,
    ]);
    expect(idOf("Anna")).toBe(id);
    expect(listRemovedMembers()).toEqual([]);
    expect(manager()).toBe(id);
    expect((await waiting(o)).people).toEqual([]);
    expect(standing("Anna")).toBe("hold");
    expect(lines(DECIDE).map(([, ...rest]) => rest)).toEqual([
      [DECIDE, "Anna"],
    ]);
    expect(signedIn(old)).toBeNull();
    expect((await comes(o, anna)).user).toBe("Anna");
  });

  // An owner disconnected the account before the removal, as in an incident.
  async function goneWithoutAccount() {
    const o = await asking();
    const anna = person("Anna");
    await connected(o, "Anna", anna);
    await disconnect(o, "Anna");
    const id = await removeMember(o, "Anna");
    const shown = await tries(o, anna);
    expect(shown).toMatchObject({ why: "removed", member: "Anna" });
    return { o, anna, id, shown };
  }

  it("connects an account that they had before", async () => {
    const { o, anna, id, shown } = await goneWithoutAccount();
    expect(await click(o, shown, "restore")).toEqual([200, undefined]);
    expect(standing("Anna")).toBe("hold");
    expect((await comes(o, anna)).user).toBe("Anna");
    expect(idOf("Anna")).toBe(id);
  });

  it("without the account, when that cannot be saved, leaves them to Connect", async () => {
    const { o, anna, shown } = await goneWithoutAccount();
    const end = block(o.srv, "company-sign-in/links.json");
    expect(await click(o, shown, "restore")).toEqual([500, "not_saved"]);
    end();
    // The click failed, so the restore has a row of its own.
    expect(lines("users.restore").map(([, ...rest]) => rest)).toEqual([
      ["users.restore", "Anna"],
    ]);
    // The restore itself is whole.
    expect(names()).toEqual(["Anna", "Morgan"]);
    expect(listRemovedMembers()).toEqual([]);
    const again = await onlyOne(o);
    expect(again).toMatchObject({ why: "same-name", connect: true });
    expect(await click(o, again, "connect")).toEqual([200, undefined]);
    expect((await comes(o, anna)).user).toBe("Anna");
  });

  it("is refused without a seat, and they stay removed", async () => {
    const o = await asking({}, { seats: true });
    const anna = person("Anna");
    await connected(o, "Anna", anna);
    await removeMember(o, "Anna");
    const shown = await tries(o, anna);
    service!.respond(() => refuse(409, { error: "seats_full", ...ANSWER }));
    expect(await click(o, shown, "restore")).toEqual([409, "seats_full"]);
    expect(names()).toEqual(["Morgan"]);
    expect(await onlyOne(o)).toEqual(shown);
  });

  it.each<[string, (o: Office) => Promise<unknown> | void]>([
    ["the caller is no owner any more", () => noOwner()],
    [
      "company sign-in was turned off",
      (o) => putEnabled(o.srv, o.owner, false),
    ],
  ])("brings nobody back when, meanwhile, %s", async (_what, change) => {
    const o = await asking({}, { seats: true });
    const anna = person("Anna");
    await connected(o, "Anna", anna);
    await removeMember(o, "Anna");
    // The seat of Anna: its call comes on its own.
    await seatGoesBack();
    service!.calls.length = 0;
    const shown = await tries(o, anna);
    const go = slowSeats();
    const answer = click(o, shown, "restore");
    await until(() => seatCalls().length === 1);
    await change(o);
    const before = names();
    go();
    expect((await answer)[0]).toBeOneOf([403, 409]);
    expect(names()).toEqual(before);
    expect(listRemovedMembers()).toHaveLength(1);
    await seatGoesBack();
  });
});

describe("Create", () => {
  it("makes a member with what the owners chose, whom the next sign-in opens", async () => {
    const o = await asking({}, { seats: true });
    const room = o.srv.agentManager.createRoom("Welcome");
    await chooseAccess(o.srv, o.owner, {
      newMembers: { rooms: [room], pack: SMALL },
    });
    const socket = await o.srv.connectWs(o.session);
    await socket.waitFor("session_context");
    const nora = person("Nora");
    const shown = await tries(o, nora);
    expect(await click(o, shown, "create", " Nora Lee ")).toEqual([
      200,
      undefined,
    ]);
    expect(seatCalls()).toEqual([true]);
    const made = getUserByName("Nora Lee")!;
    expect(given(made)).toEqual({
      role: "member",
      allowedRooms: [room],
      pack: SMALL,
      notifRooms: [room],
    });
    expect(getMemberEmail(made.id)).toMatchObject({ email: nora.email });
    expect(getMemberEmail(made.id)?.confirmedAt).toBeNumber();
    expect((await waiting(o)).people).toEqual([]);
    expect(standing("Nora Lee")).toBe("hold");
    const owner = lines(DECIDE)[0][0];
    expect(owner).not.toBe("company_sign_in");
    expect([...lines("companyAccount.newMember"), ...lines(DECIDE)]).toEqual([
      [owner, "companyAccount.newMember", "Nora Lee"],
      [owner, DECIDE, "Nora Lee"],
    ]);
    await until(() =>
      (socket.messages as { type: string; users?: { name: string }[] }[]).some(
        (m) =>
          m.type === "users_list" &&
          m.users?.some((u) => u.name === "Nora Lee"),
      ),
    );
    socket.close();

    const { user, b } = await comes(o, nora);
    expect(user).toBe("Nora Lee");
    expect(seatCalls()).toEqual([true]);
    // Her checks go on as everybody's.
    o.p.endRefreshTokensOf(nora.sub);
    await turnAfter(16);
    expect(b.user()).toBeNull();
  });

  it("gives a person of the owners group no room, and the role at their sign-in", async () => {
    const o = await asking({ ownersGroup: "boss" });
    const room = o.srv.agentManager.createRoom("Welcome");
    await chooseAccess(o.srv, o.owner, {
      newMembers: { rooms: [room], pack: SMALL },
    });
    const olga = person("Olga");
    olga.claims!.groups = ["boss"];
    expect(await click(o, await tries(o, olga), "create", "Olga")).toEqual([
      200,
      undefined,
    ]);
    // Nobody showed the account at this click.
    expect(getUserByName("Olga")).toMatchObject({
      role: "member",
      allowedRooms: [],
    });
    expect((await comes(o, olga)).user).toBe("Olga");
    expect(getUserByName("Olga")?.role).toBe("owner");
    expect(getUserByName("Olga")!.notifRooms).toContain(room);
    olga.claims!.groups = [];
    await turnAfter(16);
    expect(getUserByName("Olga")).toMatchObject({
      role: "member",
      allowedRooms: [],
    });
  });

  it.each(["in the 30 days", "after them"])(
    "lets the account of a removed member go, %s",
    async (when) => {
      const o = await asking();
      const anna = person("Anna");
      await connected(o, "Anna", anna);
      const id = await removeMember(o, "Anna");
      if (when === "after them") await purgeMember(o, id);
      const shown = await tries(o, anna);
      expect(await click(o, shown, "create", "Anna Two")).toEqual([
        200,
        undefined,
      ]);
      expect((await comes(o, anna)).user).toBe("Anna Two");
      expect(idOf("Anna Two")).not.toBe(id);
      if (when === "after them") return;
      const links = join(o.srv.stateRoot, "company-sign-in/links.json");
      expect(
        JSON.parse(readFileSync(links, "utf8")).members[id].email,
      ).toBeNull();
      // The end of the first one takes nothing from the second.
      await purgeMember(o, id);
      const srv = (fx.server = await o.srv.restart());
      expect((await comes({ srv, p: o.p }, anna)).user).toBe("Anna Two");
    },
  );

  it("asks for a name that a member can have, before a seat", async () => {
    const o = await asking({}, { seats: true });
    await o.srv.seedMember("Mia");
    await o.srv.seedMember("Rui");
    await removeMember(o, "Rui");
    // The seat of Rui: its call comes on its own.
    await seatGoesBack();
    service!.calls.length = 0;
    const shown = await tries(o, person("Nora"));
    for (const [name, want] of [
      ["", [422, "invalid_name"]],
      ["Nora 🙂", [422, "invalid_name"]],
      ["n".repeat(65), [422, "invalid_name"]],
      ["mia", [409, "name_taken"]],
      ["Rui", [409, "name_taken"]],
    ] as const)
      expect([name, await click(o, shown, "create", name)]).toEqual([
        name,
        [...want],
      ]);
    expect((await click(o, shown, "create"))[0]).toBe(422);
    expect(seatCalls()).toEqual([]);
    expect(names()).toEqual(["Mia", "Morgan"]);
    expect(await onlyOne(o)).toEqual(shown);
  });

  it("is refused without a seat as New member is, with no card for what the owner sees", async () => {
    const o = await asking({}, { seats: true });
    const shown = await tries(o, person("Nora"));
    const open = await cards(o.srv, o.session);
    service!.respond(() => refuse(409, { error: "seats_full", ...ANSWER }));
    expect(await click(o, shown, "create", "Nora")).toEqual([
      409,
      "seats_full",
    ]);
    expect(names()).toEqual(["Morgan"]);
    expect(await onlyOne(o)).toEqual(shown);
    await turnAfter(1);
    expect((await cards(o.srv, o.session)).map((a) => a.id)).toEqual(
      open.map((a) => a.id),
    );
  });

  // The answer of the seat service takes a while.
  it.each<[string, (o: Office) => Promise<unknown> | void]>([
    ["the caller is no owner any more", () => noOwner()],
    [
      "company sign-in was turned off",
      (o) => putEnabled(o.srv, o.owner, false),
    ],
    ["the office was locked for a move", () => lockOfficeNow()],
    [
      "the allowed groups changed",
      (o) => chooseAccess(o.srv, o.owner, { allowedGroups: ["else"] }),
    ],
    [
      "a member got the person's name",
      () => void createMember("Nora", { role: "member" }),
    ],
    [
      "a member got the name that the owner typed",
      () => void createMember("Nora Lee", { role: "member" }),
    ],
    [
      "another owner dismissed them",
      async (o) => click(o, await onlyOne(o), "dismiss"),
    ],
  ])(
    "makes nobody and gives the seat back when, meanwhile, %s",
    async (_what, change) => {
      const o = await asking({}, { seats: true });
      const shown = await tries(o, person("Nora"));
      const go = slowSeats();
      const answer = click(o, shown, "create", "Nora Lee");
      await until(() => seatCalls().length === 1);
      await change(o);
      const before = names();
      go();
      expect((await answer)[0]).toBeOneOf([403, 409]);
      expect(names()).toEqual(before);
      expect(lines("companyAccount.newMember")).toEqual([]);
      await seatGoesBack();
    },
  );

  it("makes one member of two clicks", async () => {
    const o = await asking({}, { seats: true });
    const shown = await tries(o, person("Nora"));
    const go = slowSeats();
    const answers = [
      click(o, shown, "create", "Nora"),
      click(o, shown, "create", "Nora Two"),
    ];
    await until(() => seatCalls().length === 1);
    go();
    const got = await Promise.all(answers);
    expect(got.map(([status]) => status).sort()).toEqual([200, 409]);
    expect(names()).toHaveLength(2);
    await seatGoesBack();
  });

  it.each(["users.json", "company-sign-in/links.json"])(
    "leaves nobody behind when %s cannot be saved, and works at the next click",
    async (file) => {
      const o = await asking({}, { seats: true });
      const nora = person("Nora");
      const shown = await tries(o, nora);
      const end = block(o.srv, file);
      expect(await click(o, shown, "create", "Nora")).toEqual([
        500,
        "not_saved",
      ]);
      end();
      expect(names()).toEqual(["Morgan"]);
      expect(listRemovedMembers()).toEqual([]);
      expect(lines("companyAccount.newMember")).toEqual([]);
      await seatGoesBack();
      expect(await onlyOne(o)).toEqual(shown);
      expect(await click(o, shown, "create", "Nora")).toEqual([200, undefined]);
      expect((await comes(o, nora)).user).toBe("Nora");
    },
  );
});

describe("Dismiss", () => {
  it("takes the person off the list until they come again, and then tells nobody", async () => {
    const o = await asking();
    const nora = person("Nora");
    const shown = await tries(o, nora);
    expect(await click(o, shown, "dismiss")).toEqual([200, undefined]);
    expect((await waiting(o)).people).toEqual([]);
    expect(lines(DECIDE)).toHaveLength(1);
    // No card comes, so the page does not say that the owners know.
    await Bun.sleep(2);
    expect((await comes(o, nora)).page).toBe("unknownPerson");
    await turnAfter(16);
    expect(await cards(o.srv, o.session)).toEqual([]);
    const again = await onlyOne(o);
    expect(again).toMatchObject({ id: shown.id, name: "Nora" });
    expect(await click(o, again, "create", "Nora")).toEqual([200, undefined]);
    expect((await comes(o, nora)).user).toBe("Nora");
  });
});

describe("Dismiss, with a clock that went back", () => {
  it("takes the person off the list too", async () => {
    const o = await asking();
    const shown = await tries(o, person("Nora"));
    later(-60);
    expect(await click(o, shown, "dismiss")).toEqual([200, undefined]);
    expect((await waiting(o)).people).toEqual([]);
  });
});

describe("an old page", () => {
  it.each<
    [
      string,
      "connect" | "create" | "dismiss" | "restore",
      (o: Office) => Promise<TestPerson>,
      (o: Office) => Promise<unknown>,
    ]
  >([
    [
      "the new person has the name of a member now",
      "create",
      async () => person("Nora"),
      (o) => o.srv.seedMember("Nora"),
    ],
    [
      "the member of that name is removed now",
      "connect",
      async (o) => {
        await o.srv.seedMember("Anna");
        return person("Anna");
      },
      (o) => removeMember(o, "Anna"),
    ],
    [
      "the removed member is gone for good now",
      "restore",
      async (o) => {
        await connected(o, "Anna");
        await removeMember(o, "Anna");
        return person("Anna");
      },
      (o) => purgeMember(o, listRemovedMembers()[0].user.id),
    ],
    [
      "the one who is alike is another member now",
      "connect",
      async (o) => {
        await connected(o, "Anna");
        await purgeMember(o, await removeMember(o, "Anna"));
        await o.srv.seedMember("Anna");
        return person("Anna");
      },
      (o) => confirmedMember(o.srv, o.owner, "Bo", "anna@acme.example"),
    ],
    [
      "the member of that name has the address too now",
      "create",
      async (o) => {
        await connected(o, "Anna", person("Else"));
        return person("Anna");
      },
      async () => {
        setMemberEmail(idOf("Anna"), "anna@acme.example");
        confirmMemberEmail(idOf("Anna"), addressHash("anna@acme.example"));
      },
    ],
    [
      "the member of that name is an owner now",
      "connect",
      async (o) => {
        await o.srv.seedMember("Anna");
        return person("Anna");
      },
      async () => setUserRoleById(idOf("Anna"), "owner"),
    ],
    [
      "the member of that name has an account now",
      "connect",
      async (o) => {
        await o.srv.seedMember("Anna");
        return person("Anna");
      },
      (o) => connected(o, "Anna", person("Else")),
    ],
    [
      "the new person is one whom an owner sees as another one now",
      "dismiss",
      async () => person("Nora"),
      (o) => o.srv.seedMember("Nora"),
    ],
  ])("changes nothing when %s: %s", async (_what, what, before, change) => {
    const o = await asking();
    const who = await before(o);
    const shown = await tries(o, who);
    await change(o);
    const then = await waiting(o);
    const all = names();
    expect(await click(o, shown, what, "New Name")).toEqual([409, "changed"]);
    expect(await waiting(o)).toEqual(then);
    expect(names()).toEqual(all);
    expect((await comes(o, who)).user).toBeNull();
    expect(lines(DECIDE)).toEqual([]);
  });

  it("is one for a person who is gone, and for a click that the line does not have", async () => {
    const o = await asking();
    const shown = await tries(o, person("Morgan"));
    for (const what of ["connect", "restore"] as const)
      expect([what, (await click(o, shown, what))[0]]).toEqual([what, 409]);
    expect((await account(o.srv, o.session, "Morgan")).connected).toBe(false);
    expect(signedIn(o.session)).toBe("Morgan");
    await click(o, shown, "dismiss");
    expect(await click(o, shown, "create", "Nora")).toEqual([409, "changed"]);
    expect(await click(o, { ...shown, id: "nobody" }, "dismiss")).toEqual([
      409,
      "changed",
    ]);
  });

  it.each<[string, unknown]>([
    ["no body", null],
    ["no such click", { do: "open", why: "new", member: null }],
    ["not what was shown", { do: "dismiss" }],
    ["a wrong member", { do: "dismiss", why: "new", member: 7 }],
  ])("a request that says %s is refused", async (_what, body) => {
    const o = await asking();
    const shown = await tries(o, person("Nora"));
    const r = await api(o.srv, `/api/company-sign-in/waiting/${shown.id}`, {
      method: "POST",
      session: o.session,
      body,
    });
    expect(r.status).toBe(422);
    expect(await onlyOne(o)).toEqual(shown);
  });
});
