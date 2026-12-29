// Company sign-in, the second switch "Only company accounts" (task ab6183d8,
// part 4), over the real routes and in the real office.
//
// What this freezes:
//   - while it is on, no link and no code signs in a member without the mark,
//     and a guest with the mark keeps them all;
//   - it goes on only when nobody would be left without a way in, and says who
//     would be; a refused member does not count;
//   - it goes off with the first switch, and never comes back by itself;
//   - the pages offer no email code that nobody can get, and no mail promises one.
//
// The mark itself is in company-sign-in-mark.test.ts. The rules with every order
// of the steps are searched in formal/company-sign-in. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { spawnAgent } from "./app-host-test-kit.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { endRefused } from "../auth/refusal.ts";
import { mutate } from "../auth/state.ts";
import {
  companyStanding,
  disconnectCompanyAccount,
} from "../company-sign-in/accounts.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import {
  addressHash,
  confirmMemberEmail,
  getMemberEmail,
} from "../mail/member-emails.ts";
import { createMember, getUserByName } from "../users.ts";
import {
  Browser,
  ENTRA,
  accept,
  account,
  api,
  code,
  connect,
  fx,
  goLive,
  idOf,
  newProvider,
  officePath,
  putEnabled,
  settings,
  signedIn,
  staff,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  MIN,
  confirmedMember,
  hasEmailForm,
  mailsTo,
  pendingMember,
  setEmail,
  setSwitch,
  tokenOf,
  wallAndWait,
  wallPage,
} from "./email-sign-in-fixture.ts";
import { mintExpiredLink } from "./member-link.ts";
import {
  block,
  comes,
  connected,
  onlyOne,
  openOffice,
  type Office,
  person,
  resetNewPeople,
  waiting,
} from "./new-people-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(async () => {
  asks = 0;
  await resetNewPeople();
});

// The second switch: the status, the code and whom it names.
async function only(
  o: Pick<Office, "srv" | "session">,
  on: unknown,
): Promise<[number, unknown, unknown?]> {
  const r = await api(o.srv, "/api/company-sign-in/only-company", {
    method: "PUT",
    session: o.session,
    body: { on },
  });
  if (r.status === 200) {
    expect(r.body.onlyCompany).toBe(on);
    return [200, undefined];
  }
  const { members } = r.body.error as { members?: string[] };
  return [r.status, code(r), ...(members ? [members] : [])] as [
    number,
    unknown,
    unknown?,
  ];
}
const ON: [number, unknown] = [200, undefined];
async function mark(o: Office, name: string, on = true): Promise<void> {
  const r = await api(o.srv, `/api/users/${name}/company-account/mark`, {
    method: on ? "PUT" : "DELETE",
    session: o.session,
  });
  expect(r.status).toBe(204);
}
const line = (username: string, owner = false) => ({ username, owner });
// The office whose owner Morgan has the mark, with email sign-in on.
async function office(): Promise<Office> {
  const o = await openOffice();
  expect((await setSwitch(o.srv, o.owner, true)).status).toBe(200);
  await mark(o, "Morgan");
  return o;
}

// One mail in a minute for an address.
let asks = 0;
const tokenIn = (url: unknown) =>
  officePath(url as string)!.slice("/i/".length);
// Which ways sign the member in now, each tried in a new browser. `session` is
// one of theirs.
async function ways(o: Office, name: string, session: string) {
  const { srv, owner } = o;
  const id = idOf(name);
  const byLink = async (r: Awaited<ReturnType<typeof api>>) => {
    if (r.status >= 300) {
      expect([r.status, code(r)]).toEqual([409, "company_account_only"]);
      return false;
    }
    return (await accept(srv, tokenIn(r.body.url))).user() === name;
  };
  const link = await byLink(
    await api(srv, "/api/invites", {
      method: "POST",
      session: o.session,
      body: { userId: id },
    }),
  );
  const device = await byLink(
    await api(srv, "/api/invites/self", { method: "POST", session }),
  );
  asks++;
  _testSetEmailLinkClock(() => Date.now() + asks * 2 * MIN);
  const { email } = getMemberEmail(id)!;
  const before = mailsTo(email, "signIn").length;
  await wallAndWait(srv, email);
  const mail = mailsTo(email, "signIn").length > before;
  const next = `${name.toLowerCase()}.${asks}@acme.example`;
  expect((await setEmail(srv, owner, name, next)).status).toBe(200);
  const confirm = tokenOf(mailsTo(next, "confirm")[0]);
  const confirms = (await accept(srv, confirm)).user() === name;
  confirmMemberEmail(id, addressHash(next));
  return { link, device, code: mail, confirm: confirms };
}
const ALL = { link: true, device: true, code: true, confirm: true };
const NONE = { link: false, device: false, code: false, confirm: false };
const linksOff = async (o: Office, name: string) =>
  (await account(o.srv, o.session, name)).linksOff;

describe("the ways in", () => {
  it("are the company account alone, but for a guest", async () => {
    const o = await office();
    const at = (name: string) =>
      confirmedMember(
        o.srv,
        o.owner,
        name,
        `${name.toLowerCase()}@acme.example`,
      );
    const [anna, bo, gus] = [await at("Anna"), await at("Bo"), await at("Gus")];
    await connected(o, "Anna");
    await mark(o, "Gus");
    expect(await ways(o, "Anna", anna.session)).toEqual(NONE);
    expect(await ways(o, "Bo", bo.session)).toEqual(ALL);
    expect(await ways(o, "Gus", gus.session)).toEqual(ALL);
    // A link from before the switch, that nobody used.
    const old = await api(o.srv, "/api/invites", {
      method: "POST",
      session: o.session,
      body: { userId: bo.id },
    });
    const knows = async (name: string) =>
      (await account(o.srv, o.session, name)).onlyCompany;
    expect(await knows("Gus")).toBe(false);

    await mark(o, "Bo");
    expect(await only(o, true)).toEqual(ON);
    // He has neither now, and his session goes on, so he can connect in it.
    await mark(o, "Bo", false);
    expect(signedIn(bo.session)).toBe("Bo");
    expect(await ways(o, "Bo", bo.session)).toEqual(NONE);
    expect((await accept(o.srv, tokenIn(old.body.url))).user()).toBeNull();
    expect(await ways(o, "Anna", anna.session)).toEqual(NONE);
    expect(await ways(o, "Gus", gus.session)).toEqual(ALL);
    expect([
      await linksOff(o, "Anna"),
      await linksOff(o, "Bo"),
      await linksOff(o, "Gus"),
    ]).toEqual([true, true, false]);
    expect([await knows("Bo"), await knows("Gus")]).toEqual([true, true]);
    expect((await settings(o.srv, o.owner)).withoutAccount).toEqual([
      line("Bo"),
    ]);
    o.p.person = person("Bo");
    await connect(o.srv, bo.session, "Bo", o.p);
    expect((await settings(o.srv, o.owner)).withoutAccount).toEqual([]);

    // Off again: the members without an account have their links.
    disconnectCompanyAccount(bo.id);
    expect(await only(o, false)).toEqual(ON);
    expect(await ways(o, "Bo", bo.session)).toEqual(ALL);
    expect(await ways(o, "Anna", anna.session)).toEqual(NONE);
  });
});

describe("the switch", () => {
  it("goes on when nobody is left without a way in, and says who would be", async () => {
    const o = await openOffice();
    for (const name of ["Zoe", "Bo", "Rita"]) await o.srv.seedMember(name);
    await connected(o, "Anna");
    // Refused, and then without an account: nothing opens for Rita anyway.
    await connected(o, "Rita");
    o.p.endRefreshTokensOf("rita");
    await turnAfter(16);
    disconnectCompanyAccount(idOf("Rita"));
    expect(companyStanding(idOf("Rita"))).toBe("refused");

    const lists = async () => {
      const s = await settings(o.srv, o.owner);
      return [s.onlyCompany, s.withoutAccount];
    };
    const all = [line("Bo"), line("Morgan", true), line("Zoe")];
    expect(await lists()).toEqual([false, all]);
    expect(await only(o, true)).toEqual([
      409,
      "members_without_account",
      ["Bo", "Morgan", "Zoe"],
    ]);
    await api(o.srv, "/api/users/Zoe", {
      method: "DELETE",
      session: o.session,
    });
    await connected(o, "Bo");
    expect(await only(o, true)).toEqual([
      409,
      "members_without_account",
      ["Morgan"],
    ]);
    expect(await lists()).toEqual([false, [line("Morgan", true)]]);
    await mark(o, "Morgan");
    expect(await only(o, true)).toEqual(ON);
    const srv = (fx.server = await o.srv.restart());
    expect(await settings(srv, o.owner)).toMatchObject({
      onlyCompany: true,
      withoutAccount: [],
    });
    expect(await only({ ...o, srv }, false)).toEqual(ON);
    expect((await settings(srv, o.owner)).onlyCompany).toBe(false);
  });

  it("asks who is left in the step that writes", async () => {
    const o = await office();
    const gate = Promise.withResolvers<void>();
    const busy = mutate(() => gate.promise);
    const answer = only(o, true);
    // Time to come to the step that waits.
    await Bun.sleep(50);
    createMember("Bo", { role: "member" });
    gate.resolve();
    await busy;
    expect(await answer).toEqual([409, "members_without_account", ["Bo"]]);
    expect((await settings(o.srv, o.owner)).onlyCompany).toBe(false);
  });

  it("asks again who clicks in the step that writes", async () => {
    const o = await office();
    const { rawSessionId } = await o.srv.seedMember("Olga");
    const owner = await api(o.srv, "/api/users/Olga", {
      method: "PATCH",
      session: o.session,
      body: { role: "owner" },
    });
    expect(owner.status).toBe(200);
    await mark(o, "Olga");
    expect(await only(o, true)).toEqual(ON);
    const gate = Promise.withResolvers<void>();
    const end = mutate(async () => {
      await gate.promise;
      endRefused(idOf("Olga"));
    });
    const answer = only({ ...o, session: rawSessionId }, false);
    await Bun.sleep(50);
    gate.resolve();
    await end;
    expect((await answer)[0]).toBe(401);
    expect((await settings(o.srv, o.owner)).onlyCompany).toBe(true);
  });

  it("goes off with the first one, and stays off when that goes on again", async () => {
    const o = await office();
    expect(await only(o, true)).toEqual(ON);
    expect((await putEnabled(o.srv, o.owner, false)).body.onlyCompany).toBe(
      false,
    );
    for (const on of [true, false])
      expect(await only(o, on)).toEqual([409, "not_on"]);
    // Added in between, with nothing but a link.
    const { rawSessionId } = await o.srv.seedMember("Bo");
    await setEmail(o.srv, o.owner, "Bo", "bo@acme.example");
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    expect((await settings(o.srv, o.owner)).onlyCompany).toBe(false);
    expect(await ways(o, "Bo", rawSessionId)).toMatchObject({
      link: true,
      device: true,
    });
  });

  it("stays on with a new provider", async () => {
    const o = await office();
    await only(o, true);
    const next = newProvider(ENTRA);
    next.person = staff("it-admin");
    installProviders(next);
    await goLive(o.srv, o.owner, next);
    expect(await settings(o.srv, o.owner)).toMatchObject({
      onlyCompany: true,
      provider: { issuer: ENTRA },
    });
  });

  it("is on or off, and nothing else, and changes nothing when it cannot be saved", async () => {
    const o = await office();
    for (const on of ["yes", 1, null, undefined])
      expect(await only(o, on)).toEqual([422, "invalid_request"]);
    const end = block(o.srv, "company-sign-in/settings.json");
    expect((await only(o, true))[0]).toBe(500);
    expect((await settings(o.srv, o.owner)).onlyCompany).toBe(false);
    end();
    expect((await settings(o.srv, o.owner)).onlyCompany).toBe(false);
    expect(await only(o, true)).toEqual(ON);
  });

  it.each<[string, unknown, number]>([
    ["from before it", undefined, 200],
    ["with a damaged one", "yes", 503],
    ["with none", null, 503],
  ])("a file %s", async (_what, stored, status) => {
    const o = await office();
    await only(o, true);
    const file = join(o.srv.stateRoot, "company-sign-in", "settings.json");
    const srv = (fx.server = await o.srv.restart({
      beforeBoot: () => {
        const all = JSON.parse(readFileSync(file, "utf8"));
        expect(all.onlyCompany).toBe(true);
        writeFileSync(file, JSON.stringify({ ...all, onlyCompany: stored }));
      },
    }));
    if (status === 200)
      expect((await settings(srv, o.owner)).onlyCompany).toBe(false);
    // Nobody is in while the office does not know who may be.
    else expect(signedIn(o.session)).toBeNull();
  });
});

// What an agent hears when it asks an owner for a member's link. The mint itself
// answers the same (ways()), but then the owner has a card that cannot work.
it("an agent's ask for a link opens only for a member whom a link signs in", async () => {
  const o = await office();
  for (const name of ["Anna", "Bo", "Gus"])
    await confirmedMember(
      o.srv,
      o.owner,
      name,
      `${name.toLowerCase()}@acme.example`,
    );
  await connected(o, "Anna");
  await mark(o, "Gus");
  const { id } = await spawnAgent(o.srv, "Helper");
  const bearer = mintAgentToken(id, idOf("Morgan"));
  const asked = async (username: string) => {
    const r = await o.srv.http(`/api/agents/${id}/asks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: "Please make a link.",
        step: { kind: "sign-in-link", username },
        member: "Morgan",
      }),
    });
    const body = (await r.json()) as { error?: { code: string } };
    return r.ok ? "opens" : [r.status, body.error?.code];
  };
  const refused = [409, "company_account_only"];
  expect(await asked("Anna")).toEqual(refused);
  expect(await asked("Bo")).toBe("opens");
  await mark(o, "Bo");
  expect(await only(o, true)).toEqual(ON);
  await mark(o, "Bo", false);
  expect(await asked("Bo")).toEqual(refused);
  expect(await asked("Gus")).toBe("opens");
  // Turned off, everybody has links again.
  expect((await putEnabled(o.srv, o.owner, false)).status).toBe(200);
  expect(await asked("Anna")).toBe("opens");
});

describe("a member whom an owner adds while it is on", () => {
  it("comes in by their address at the provider, and has no link and no code", async () => {
    const o = await office();
    await only(o, true);
    const id = await pendingMember(o.srv, o.owner, "Nora", "nora@acme.example");
    expect((await settings(o.srv, o.owner)).withoutAccount).toEqual([
      line("Nora"),
    ]);
    const link = await api(o.srv, "/api/invites", {
      method: "POST",
      session: o.session,
      body: { userId: id },
    });
    expect([link.status, code(link)]).toEqual([409, "company_account_only"]);
    expect((await comes(o, person("Nora"))).user).toBe("Nora");
    expect(getUserByName("Nora")!.id).toBe(id);
    expect((await settings(o.srv, o.owner)).withoutAccount).toEqual([]);
  });

  it("without an address waits for an owner, or gets the mark", async () => {
    const o = await office();
    await only(o, true);
    for (const name of ["Nora", "Gus"])
      expect(
        (
          await api(o.srv, "/api/users", {
            method: "POST",
            session: o.session,
            body: { name, role: "member" },
          })
        ).status,
      ).toBeLessThan(300);
    expect((await comes(o, person("Nora"))).user).toBeNull();
    expect(await onlyOne(o)).toMatchObject({ member: "Nora", connect: true });
    await mark(o, "Gus");
    const link = await api(o.srv, "/api/invites", {
      method: "POST",
      session: o.session,
      body: { userId: idOf("Gus") },
    });
    expect((await accept(o.srv, tokenIn(link.body.url))).user()).toBe("Gus");
    expect((await waiting(o)).people).toHaveLength(1);
  });

  it("gets no mail about a code that never comes", async () => {
    const o = await office();
    const invite = async (name: string) => {
      const r = await api(o.srv, `/api/users/${name}/email/sign-in-link`, {
        method: "POST",
        session: o.session,
      });
      return [r.status, code(r)];
    };
    const mails = (name: string) =>
      mailsTo(`${name.toLowerCase()}@acme.example`, "invite").length;
    for (const name of ["Nora", "Gus"])
      await pendingMember(
        o.srv,
        o.owner,
        name,
        `${name.toLowerCase()}@acme.example`,
      );
    expect(await invite("Nora")).toEqual([200, undefined]);
    await mark(o, "Nora");
    await mark(o, "Gus");
    await only(o, true);
    await mark(o, "Nora", false);
    expect(await invite("Nora")).toEqual([409, "company_account_only"]);
    expect(await invite("Gus")).toEqual([200, undefined]);
    expect([mails("Nora"), mails("Gus")]).toEqual([1, 1]);
    // What keeps everybody from a code comes first.
    await setSwitch(o.srv, o.owner, false);
    expect(await invite("Nora")).toEqual([409, "email_sign_in_off"]);
  });
});

describe("the pages before a sign-in", () => {
  it("ask for an email while one member can get a code", async () => {
    const o = await openOffice();
    await setSwitch(o.srv, o.owner, true);
    await connected(o, "Morgan");
    const expired = (await mintExpiredLink("Gus")).rawToken;
    const pages = async () => {
      const old = await new Browser(o.srv).get(`/i/${expired}`);
      expect(old.status).toBe(410);
      const html = [await wallPage(o.srv), await old.text()];
      for (const page of html) expect(page).toContain('href="/auth/company?');
      return html.map(hasEmailForm);
    };
    // Without the second switch as ever, also when nobody has an address.
    expect(await pages()).toEqual([true, true]);
    await setEmail(o.srv, o.owner, "Gus", "gus@guest.example");
    await mark(o, "Gus");
    expect(await only(o, true)).toEqual(ON);
    expect(await pages()).toEqual([true, true]);
    await mark(o, "Gus", false);
    expect(await pages()).toEqual([false, false]);
    expect(await only(o, false)).toEqual(ON);
    expect(await pages()).toEqual([true, true]);
  });
});
