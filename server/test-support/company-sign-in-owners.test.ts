// Company sign-in, the owners (task ab6183d8, part 2, slice 3), in the real
// office: which owners count while some are paused, the two cards in their
// Inbox, and the audit log.
//
// What this freezes:
//   - an owner who is paused is no way back into the office: they count neither
//     as the last owner nor as a signed-in one, are the heir only when no owner
//     is open, and are asked about no link;
//   - a refused person cannot bring a dismissed card back, and neither can a
//     restart or a file that cannot be read;
//   - each pause and its end are in the audit log, once.
//
// When the cards open is in company-sign-in/owner-cards.test.ts, what fails in
// company-sign-in-failing.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { officeAuditStore } from "../audit-store.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { openOwners } from "../open-owners.ts";
import { createMember, getUserById, getUserByName } from "../users.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import {
  Browser,
  accept,
  adminLink,
  adminSession,
  api,
  chooseAccess,
  code,
  connect,
  connectedOffice,
  fx,
  idOf,
  officePath,
  resetCompanyFixture,
  signedIn,
  staff,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import type { TestServer } from "./harness.ts";

const DAY = 24 * 60;
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

// Morgan, the first owner, has no company account; `owners` have one, and so do
// `members`.
async function officeWith(owners: string[], members: string[] = []) {
  const o = await connectedOffice([...owners, ...members]);
  const morgan = o.owner.rawSessionId;
  for (const name of owners) {
    const r = await patch(o.srv, morgan, name, { role: "owner" });
    expect(r.status).toBe(200);
  }
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return { ...o, morgan };
}
type Office = Awaited<ReturnType<typeof officeWith>>;
const patch = (srv: TestServer, session: string, name: string, body: unknown) =>
  api(srv, `/api/users/${name}`, { method: "PATCH", session, body });
const remove = (srv: TestServer, session: string, name: string) =>
  api(srv, `/api/users/${name}`, { method: "DELETE", session });

// Everybody who is connected is on hold from now on.
async function holdAll({ p }: Pick<Office, "p">) {
  p.faults = { down: "all" };
  await turnAfter(DAY + 1);
}
async function endHold({ p }: Pick<Office, "p">) {
  p.faults = {};
  await turnAfter(2);
}
async function refuse({ p }: Pick<Office, "p">, name: string) {
  p.endRefreshTokensOf(name.toLowerCase());
  await turnAfter(16);
  expect(companyStanding(idOf(name))).toBe("refused");
}

describe("the last owner", () => {
  it.each(["hold", "refused"])(
    "a paused owner is not another one: %s",
    async (how) => {
      const o = await officeWith(["Olga"]);
      if (how === "hold") await holdAll(o);
      else await refuse(o, "Olga");
      expect(openOwners().map((u) => u.name)).toEqual(["Morgan"]);
      const demoted = await patch(o.srv, o.morgan, "Morgan", {
        role: "member",
      });
      expect([demoted.status, code(demoted)]).toEqual([409, "last_owner"]);
      expect(getUserByName("Morgan")?.role).toBe("owner");
      const out = await o.srv.http("/auth/logout", {
        method: "POST",
        rawSessionId: o.morgan,
      });
      expect(out.status).toBe(409);
      expect(signedIn(o.morgan)).toBe("Morgan");
      // The paused one can go.
      const other = await patch(o.srv, o.morgan, "Olga", { role: "member" });
      expect(other.status).toBe(200);
    },
  );

  it("the session of an owner on hold is no way back in, and is one again after it", async () => {
    const o = await officeWith(["Olga"]);
    // An open owner who is signed out.
    expect(createMember("Omar", { role: "owner" }).ok).toBe(true);
    await holdAll(o);
    const demote = () => patch(o.srv, o.morgan, "Morgan", { role: "member" });
    const r = await demote();
    expect([r.status, code(r)]).toEqual([409, "would_strand_office"]);
    await endHold(o);
    expect(signedIn(o.sessions.Olga)).toBe("Olga");
    expect((await demote()).status).toBe(200);
  });

  it("counts every owner while the switch is off", async () => {
    const o = await officeWith(["Olga"]);
    await holdAll(o);
    const r = await api(o.srv, "/api/company-sign-in/enabled", {
      method: "PUT",
      session: o.morgan,
      body: { enabled: false },
    });
    expect(r.status).toBe(200);
    expect(
      openOwners()
        .map((u) => u.name)
        .sort(),
    ).toEqual(["Morgan", "Olga"]);
    expect(
      (await patch(o.srv, o.morgan, "Morgan", { role: "member" })).status,
    ).toBe(200);
  });
});

describe("the heir of a removed member", () => {
  // Morgan is the oldest owner, and has an account here.
  async function withAgent(members: string[]) {
    const o = await officeWith(["Olga"], members);
    o.p.person = staff("morgan");
    await connect(o.srv, o.morgan, "Morgan", o.p);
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
      undefined,
      "claude",
      undefined,
      idOf(members[0]),
    );
    return {
      ...o,
      heir: () => {
        const { userId } = o.srv.agentManager.getAgent(agent!.id)!;
        return userId && getUserById(userId)?.name;
      },
    };
  }

  it("is the oldest open owner", async () => {
    const o = await withAgent(["Anna"]);
    await refuse(o, "Morgan");
    const r = await remove(o.srv, o.sessions.Olga, "Anna");
    expect(r.status).toBeLessThan(300);
    expect(o.heir()).toBe("Olga");
  });

  it("is the oldest owner when all are paused and a member deletes themselves", async () => {
    const o = await withAgent(["Anna"]);
    // Anna has the mark, so she is open.
    const anna = await adminSession(o.srv, "Anna");
    await holdAll(o);
    expect(openOwners()).toEqual([]);
    const r = await remove(o.srv, anna, "Anna");
    expect(r.status).toBeLessThan(300);
    expect(o.heir()).toBe("Morgan");
  });
});

describe("a guest with an expired link", () => {
  async function olgasLink() {
    const o = await officeWith(["Olga"]);
    await o.srv.seedMember("Bo");
    const made = await api(o.srv, "/api/invites", {
      method: "POST",
      session: o.sessions.Olga,
      body: { userId: idOf("Bo") },
    });
    expect(made.status).toBeLessThan(300);
    const token = officePath(made.body.url as string)!.slice("/i/".length);
    await holdAll(o);
    // The link lives for three days.
    await turnAfter(3 * DAY);
    return {
      ...o,
      token,
      opens: async () => (await accept(o.srv, token)).user(),
      ask: () => askFor(o.srv, token),
      extend: () =>
        api(o.srv, `/api/invites/${token.slice(0, 8)}/extend`, {
          method: "POST",
          session: o.morgan,
        }),
    };
  }
  const askFor = async (srv: TestServer, token: string) => {
    const res = await srv.http("/auth/invite-renewal", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    return { status: res.status, text: await res.text() };
  };
  const links = async (srv: TestServer, session: string) =>
    (await asksOf(srv, session)).filter((a) => a.signInLinkRenewal);

  it("asks an open owner for a maker on hold, and that owner's Re-enable makes the link work", async () => {
    const o = await olgasLink();
    expect((await o.ask()).status).toBe(200);
    expect(await links(o.srv, o.morgan)).toHaveLength(1);
    expect(await o.opens()).toBeNull();
    expect((await o.extend()).status).toBe(200);
    expect(companyStanding(idOf("Olga"))).toBe("hold");
    expect(await links(o.srv, o.morgan)).toEqual([]);
    expect(await o.opens()).toBe("Bo");
  });

  it("is told when no owner can answer", async () => {
    const o = await olgasLink();
    const asked = await o.ask();
    const [first] = await links(o.srv, o.morgan);
    await dismiss(o.srv, o.morgan, first.id);
    // Morgan connects while the provider answers, and is on hold after it.
    o.p.faults = {};
    o.p.person = staff("morgan");
    await connect(o.srv, o.morgan, "Morgan", o.p);
    await holdAll(o);
    expect(openOwners()).toEqual([]);
    // Olga's link waits on her hold, and can still be extended.
    const nobody = await o.ask();
    expect(nobody.text).not.toBe(asked.text);
    o.p.faults = {};
    await turnAfter(2);
    expect(await links(o.srv, o.morgan)).toEqual([]);
  });

  it("a link of the admin socket works after an extend also while its member is refused", async () => {
    const o = await officeWith([], ["Anna"]);
    const token = await adminLink("Anna");
    const extended = await api(
      o.srv,
      `/api/invites/${token.slice(0, 8)}/extend`,
      { method: "POST", session: o.morgan },
    );
    expect(extended.status).toBe(200);
    await refuse(o, "Anna");
    expect((await accept(o.srv, token)).user()).toBe("Anna");
  });
});

// ---- The cards ----

async function asksOf(
  srv: TestServer,
  session: string,
): Promise<AskMemberWire[]> {
  const r = await srv.http("/api/asks", { rawSessionId: session });
  expect(r.status).toBe(200);
  return (await r.json()) as AskMemberWire[];
}
const cards = async (srv: TestServer, session: string) =>
  (await asksOf(srv, session)).filter(
    (a) => a.office?.feature === "company-sign-in",
  );
const lists = async (srv: TestServer, session: string) =>
  (await cards(srv, session)).filter((a) => a.companyPausedCard);
const rings = async (srv: TestServer, session: string) =>
  (await cards(srv, session)).filter((a) => !a.companyPausedCard);
async function dismiss(srv: TestServer, session: string, id: string) {
  const r = await api(srv, `/api/asks/${id}/dismiss`, {
    method: "POST",
    session,
    body: {},
  });
  expect(r.status).toBeLessThan(300);
}

describe("the owners' cards", () => {
  it("the list of the paused rings nobody and names nobody; the failed check rings; each goes with its cause", async () => {
    const o = await officeWith(["Olga"], ["Anna"]);
    await refuse(o, "Anna");
    for (const session of [o.morgan, o.sessions.Olga]) {
      const [card, ...more] = await cards(o.srv, session);
      expect(more).toEqual([]);
      expect(card).toMatchObject({ priority: "P2", companyPausedCard: true });
      expect(card.page).toBeUndefined();
      expect(card.prompt).not.toContain("Anna");
    }
    expect(await cards(o.srv, o.sessions.Olga)).toHaveLength(1);

    o.p.faults = {
      refreshError: {
        error: "invalid_client",
        description: "SECRET-TEXT",
        status: 401,
      },
    };
    await turnAfter(16);
    const [ring] = await rings(o.srv, o.morgan);
    expect(ring).toMatchObject({ priority: "P1", page: { state: "ringing" } });
    expect(ring.prompt).not.toContain("SECRET-TEXT");
    o.p.faults = {};
    await turnAfter(16);
    expect(await rings(o.srv, o.morgan)).toEqual([]);

    await new Browser(o.srv).signIn(o.p);
    o.p.person = o.people.Anna;
    await new Browser(o.srv).signIn(o.p);
    // With no turn between.
    expect(await cards(o.srv, o.morgan)).toEqual([]);
  });

  it("a refused person who comes back to the wall, and a restart, bring no dismissed card back", async () => {
    const o = await officeWith([], ["Anna"]);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["staff"] });
    o.people.Anna.claims!.groups = ["guests"];
    await turnAfter(16);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    const [card] = await lists(o.srv, o.morgan);
    const since = async (srv: TestServer) => {
      const r = await api(srv, "/api/company-sign-in/paused", {
        session: o.morgan,
      });
      const [one] = (r.body as { members: { since: number; cause: string }[] })
        .members;
      expect(one.cause).toBe("groups");
      return one.since;
    };
    const before = await since(o.srv);
    await dismiss(o.srv, o.morgan, card.id);
    o.p.person = o.people.Anna;
    for (let i = 0; i < 3; i++) {
      const b = new Browser(o.srv);
      expect((await b.signIn(o.p)).status).toBe(403);
      await turnAfter(20);
      expect(await lists(o.srv, o.morgan)).toEqual([]);
    }
    expect(await since(o.srv)).toBe(before);
    const srv = (fx.server = await o.srv.restart());
    startOfficeCompanyChecks();
    await turnAfter(20);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    expect(await lists(srv, o.morgan)).toEqual([]);
    expect(await since(srv)).toBe(before);
  });

  // Remove member is for the refused only (task 557ce78d).
  it("the list of the paused tells its lines: who has a button, in the order of the list", async () => {
    const o = await officeWith([], ["Anna", "Bea"]);
    await refuse(o, "Bea");
    const told = async () =>
      (await lists(o.srv, o.morgan)).map((card) => card.companyLines);
    expect(await told()).toEqual([[true]]);
    await holdAll(o);
    const r = await api(o.srv, "/api/company-sign-in/paused", {
      session: o.morgan,
    });
    const { members } = r.body as {
      members: { username: string; refused: boolean }[];
    };
    expect(members.map((m) => [m.username, m.refused])).toEqual([
      ["Bea", true],
      ["Anna", false],
    ]);
    expect(await told()).toEqual([[true, false]]);
  });

  it("go at once with a removal and with the owner's role", async () => {
    const o = await officeWith(["Olga"], ["Anna"]);
    await refuse(o, "Anna");
    expect(await lists(o.srv, o.sessions.Olga)).toHaveLength(1);
    const r = await patch(o.srv, o.morgan, "Olga", { role: "member" });
    expect(r.status).toBe(200);
    expect(await lists(o.srv, o.sessions.Olga)).toEqual([]);
    expect(await lists(o.srv, o.morgan)).toHaveLength(1);
    expect((await remove(o.srv, o.morgan, "Anna")).status).toBeLessThan(300);
    expect(await lists(o.srv, o.morgan)).toEqual([]);
  });

  it("stay as they are while the records cannot be read", async () => {
    const o = await officeWith([], ["Anna", "Bea"]);
    await refuse(o, "Anna");
    o.p.faults = { refreshError: { error: "invalid_client", status: 401 } };
    await turnAfter(16);
    const ids = async (srv: TestServer) =>
      (await cards(srv, o.morgan)).map((a) => a.id).sort();
    const open = await ids(o.srv);
    expect(open).toHaveLength(2);
    const file = join(o.srv.stateRoot, "company-sign-in/links.json");
    const good = readFileSync(file, "utf8");
    const srv = (fx.server = await o.srv.restart({
      beforeBoot: () => writeFileSync(file, good.slice(0, -10)),
    }));
    startOfficeCompanyChecks();
    await companyCheckTurn();
    await turnAfter(1);
    expect(companyStanding(idOf("Morgan"))).toBe("hold");
    writeFileSync(file, good);
    await companyCheckTurn();
    expect(companyStanding(idOf("Morgan"))).toBe("open");
    expect(await ids(srv)).toEqual(open);
  });
});

// ---- The audit log ----

describe("the audit log", () => {
  const lines = () =>
    ["companyAccount.pause", "companyAccount.resume"]
      .flatMap(
        (operation) => officeAuditStore().list({ operation, limit: 50 }).items,
      )
      .sort((a, b) => a.sequence - b.sequence)
      .map((e) => {
        expect(e.actor.kind).toBe("company_sign_in");
        expect(e.targets).toHaveLength(1);
        return [
          e.operation.slice("companyAccount.".length),
          getUserById(e.targets[0])?.name,
          e.companyPause?.cause ?? null,
          e.companyPause?.detail ?? null,
        ];
      });

  it("has one line for each pause with its cause, and one for its end", async () => {
    const o = await officeWith([], ["Anna", "Bea"]);
    o.p.person = o.people.Anna;
    o.p.faults = { down: "token" };
    await turnAfter(DAY + 1);
    await turnAfter(5);
    expect(lines().sort()).toEqual([
      ["pause", "Anna", "not_checked", null],
      ["pause", "Bea", "not_checked", null],
    ]);
    await endHold(o);
    expect(lines().slice(2).sort()).toEqual([
      ["resume", "Anna", null, null],
      ["resume", "Bea", null, null],
    ]);
    o.p.faults = {
      refreshError: { error: "invalid_grant", description: "deactivated" },
    };
    await turnAfter(16);
    o.p.faults = {};
    await new Browser(o.srv).signIn(o.p);
    expect(lines().slice(4).sort()).toEqual([
      ["pause", "Anna", "provider", "deactivated"],
      ["pause", "Bea", "provider", "deactivated"],
      ["resume", "Anna", null, null],
    ]);
  });

  it("gets no second line from a restart, and none from a removal", async () => {
    const o = await officeWith([], ["Anna", "Bea"]);
    await refuse(o, "Anna");
    expect(lines()).toHaveLength(1);
    fx.server = await o.srv.restart();
    startOfficeCompanyChecks();
    await companyCheckTurn();
    await turnAfter(1);
    expect(lines()).toHaveLength(1);
    expect((await remove(fx.server, o.morgan, "Anna")).status).toBeLessThan(
      300,
    );
    await turnAfter(1);
    expect(
      officeAuditStore().list({ operation: "companyAccount.resume", limit: 5 })
        .items,
    ).toEqual([]);
  });
});
