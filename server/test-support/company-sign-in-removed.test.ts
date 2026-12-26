// Company sign-in, a removed member at the end of the 30 days (task ab6183d8,
// part 3), in the real office.
//
// What this freezes: the office forgets who they were, and still makes nobody of
// an account that an owner removed, also of one that they had before; and it
// never forgets a person because a file could not be read.
//
// What a removed account can do before that is in company-sign-in-owners and
// formal/company-sign-in/people.test.ts. Zero LLM.

import { afterEach, beforeAll, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "fs";
import { join } from "path";
import { sweepCompanyRecords } from "../company-sign-in/accounts.ts";
import { listRemovedMembers } from "../removed-members.ts";
import { listUsers } from "../users.ts";
import {
  Browser,
  api,
  chooseAccess,
  connect,
  connectedOffice,
  fx,
  idOf,
  later,
  resetCompanyFixture,
  signedIn,
  staff,
  storedFiles,
  warmUp,
} from "./company-sign-in-fixture.ts";
import type { TestServer } from "./harness.ts";
import type { OidcTestProvider, TestPerson } from "./oidc-test-provider.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const DAYS = 24 * 60;
const names = () =>
  listUsers()
    .map((u) => u.name)
    .sort();
const linksOf = (srv: TestServer) =>
  join(srv.stateRoot, "company-sign-in/links.json");
interface Links {
  members: Record<string, unknown>;
  removedAccounts: string[];
}
const read = (srv: TestServer) =>
  JSON.parse(readFileSync(linksOf(srv), "utf8")) as Links;

// Anna had the account "anna.old", then "anna", and an owner removed her. Bo is
// connected. A first sign-in makes a member.
async function annaRemoved() {
  const o = await connectedOffice(["Anna", "Bo"]);
  const { srv, owner, p } = o;
  const session = owner.rawSessionId;
  const send = (method: string, path: string) =>
    api(o.srv, path, { method, session }).then((r) => {
      expect([path, r.status < 300]).toEqual([path, true]);
    });
  await send("DELETE", "/api/users/Anna/company-account");
  p.person = staff("anna.new");
  await connect(srv, o.sessions.Anna, "Anna", p);
  await chooseAccess(srv, owner, { autoMembers: true });
  const id = idOf("Anna");
  const accounts = [o.people.Anna, staff("anna.new")];
  await send("DELETE", "/api/users/Anna");
  expect(listRemovedMembers().map((m) => m.user.id)).toEqual([id]);
  return { ...o, session, id, accounts, send };
}
type Case = Awaited<ReturnType<typeof annaRemoved>>;

// They come with a name and an address of nobody, so only the account tells.
const nobody = (sub: string) => `Else ${sub}`;
async function comes(srv: TestServer, p: OidcTestProvider, who: TestPerson) {
  p.person = {
    ...who,
    name: nobody(who.sub),
    email: `else.${who.sub}@x.example`,
  };
  const b = new Browser(srv);
  return [(await b.signIn(p)).status, b.user()];
}
// Beside the list of who waits for an owner: a try of today puts them there.
const holds = (srv: TestServer, words: string[]) => {
  const texts = storedFiles(srv).map(({ path, text }) =>
    path.endsWith("links.json")
      ? JSON.stringify({ ...JSON.parse(text), waiting: [] })
      : text,
  );
  return words.filter((word) => texts.some((text) => text.includes(word)));
};
const WORDS = ["anna.new", "anna@acme.example", '"anna'];

async function isForgottenAndStaysOut(o: Case, srv: TestServer) {
  expect(listRemovedMembers()).toEqual([]);
  expect(Object.keys(read(srv).members)).toEqual([idOf("Bo")]);
  expect(holds(srv, [o.id, ...WORDS])).toEqual([]);
  for (const who of o.accounts)
    expect(await comes(srv, o.p, who)).toEqual([403, null]);
  expect(names()).toEqual(["Bo", "Morgan"]);
}

it("Delete now forgets who they were, and none of their accounts comes back", async () => {
  const o = await annaRemoved();
  // Until then the record says it.
  expect(read(o.srv).members).toHaveProperty(o.id);
  for (const who of o.accounts)
    expect(await comes(o.srv, o.p, who)).toEqual([403, null]);
  await o.send("DELETE", `/api/removed-members/${o.id}`);
  await isForgottenAndStaysOut(o, o.srv);
  // The account is what stays out: a new person comes in.
  expect(await comes(o.srv, o.p, staff("nora"))).toEqual([303, nobody("nora")]);
  expect(signedIn(o.sessions.Bo)).toBe("Bo");
  // The next removal does not end the first one.
  const bo = idOf("Bo");
  await o.send("DELETE", "/api/users/Bo");
  await o.send("DELETE", `/api/removed-members/${bo}`);
  expect(Object.keys(read(o.srv).members)).not.toContain(bo);
  for (const who of [...o.accounts, o.people.Bo])
    expect(await comes(o.srv, o.p, who)).toEqual([403, null]);
});

it("the end of the 30 days does the same, at a start", async () => {
  const o = await annaRemoved();
  later(29 * DAYS);
  let srv = (fx.server = await o.srv.restart());
  expect(read(srv).members).toHaveProperty(o.id);
  later(2 * DAYS);
  srv = fx.server = await srv.restart();
  expect(listRemovedMembers()).toEqual([]);
  await isForgottenAndStaysOut(o, srv);
  // And the next start keeps it.
  srv = fx.server = await srv.restart();
  await isForgottenAndStaysOut(o, srv);
});

it("a write that fails takes nothing away, and the next start does it", async () => {
  const o = await annaRemoved();
  const inTheWay = `${linksOf(o.srv)}.tmp`;
  mkdirSync(inTheWay);
  const before = readFileSync(linksOf(o.srv), "utf8");
  await o.send("DELETE", `/api/removed-members/${o.id}`);
  expect(readFileSync(linksOf(o.srv), "utf8")).toBe(before);
  for (const who of o.accounts)
    expect(await comes(o.srv, o.p, who)).toEqual([403, null]);
  rmdirSync(inTheWay);
  const srv = (fx.server = await o.srv.restart());
  await isForgottenAndStaysOut(o, srv);
});

// Each of these reads as if everybody had left.
it.each<[string, string, string]>([
  ["the members are lost", "users.json", "{}"],
  ["the removed members cannot be read", "removed-members.json", "{ broken"],
  ["the records cannot be read", "company-sign-in/links.json", "{ broken"],
])("nobody is forgotten at a start when %s", async (_what, file, text) => {
  const o = await annaRemoved();
  const path = join(o.srv.stateRoot, file);
  const good = readFileSync(path, "utf8");
  const links = readFileSync(linksOf(o.srv), "utf8");
  let srv = (fx.server = await o.srv.restart({
    beforeBoot: () => writeFileSync(path, text),
  }));
  sweepCompanyRecords();
  expect(readFileSync(linksOf(srv), "utf8")).toBe(
    file.endsWith("links.json") ? text : links,
  );
  srv = fx.server = await srv.restart({
    beforeBoot: () => writeFileSync(path, good),
  });
  expect(Object.keys(read(srv).members).sort()).toEqual(
    [o.id, idOf("Bo")].sort(),
  );
});

it("the end of the 30 days bans no account that another member has by now", async () => {
  const { srv, owner, p, sessions, people } = await connectedOffice(["Anna"]);
  const bo = (await srv.seedMember("Bo")).rawSessionId;
  const send = async (path: string) =>
    expect(
      (await api(srv, path, { method: "DELETE", session: owner.rawSessionId }))
        .status,
    ).toBeLessThan(300);
  const take = (session: string, name: string, who: TestPerson) => {
    p.person = who;
    return connect(srv, session, name, p);
  };
  // Anna goes to a new account, and Bo takes the one that she had.
  await send("/api/users/Anna/company-account");
  await take(sessions.Anna, "Anna", staff("anna.new"));
  await take(bo, "Bo", people.Anna);
  const id = idOf("Anna");
  await send("/api/users/Anna");
  await send(`/api/removed-members/${id}`);
  await send("/api/users/Bo/company-account");
  await take(bo, "Bo", people.Anna);
  // The one that nobody has stays out.
  expect(await comes(srv, p, staff("anna.new"))).toEqual([403, null]);
});
