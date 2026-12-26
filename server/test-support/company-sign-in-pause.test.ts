// Company sign-in, the pause (task ab6183d8, part 2): what a refusal ends, and
// that nothing brings it back.
//
// What this freezes:
//   - a refusal ends the person's sessions, their links and the links that they
//     made for others, and only a new sign-in, or the mark, opens the member;
//   - a full disk, a stop between two writes or damaged records open nothing;
//   - a hold ends nothing, and closes the sessions of the admin socket too;
//   - the USE of an admin socket link gives the mark "signs in without a
//     company account", and never while the feature is hidden;
//   - each change of a standing is reported once, also one by the clock.
//
// The answers of the provider are in company-sign-in-check.test.ts. The
// decisions themselves are searched in formal/company-sign-in. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "fs";
import { join } from "path";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { mailsTo, setEmail, tokenOf } from "./email-sign-in-fixture.ts";
import {
  Browser,
  accept,
  adminLink,
  api,
  connect,
  connectedOffice,
  fx,
  heldTokens,
  idOf,
  later,
  liveOffice,
  officePath,
  putEnabled,
  resetCompanyFixture,
  signedIn,
  staff,
  startChecks,
  storedFiles,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import type { SeededIdentity, TestServer } from "./harness.ts";
import type { OidcTestProvider } from "./oidc-test-provider.ts";

const HOUR = 60;
const REFUSED = { refreshError: { error: "invalid_grant" } };

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

// Who a link signs in, in a new browser; null for a link that opens nothing.
const opens = async (srv: TestServer, token: string) =>
  (await accept(srv, token)).user();
// The link that an owner makes for a member on the Access page.
async function ownerLink(srv: TestServer, session: string, name: string) {
  const r = await api(srv, "/api/invites", {
    method: "POST",
    session,
    body: { userId: idOf(name) },
  });
  expect(r.status).toBeLessThan(300);
  return officePath(r.body.url as string)!.slice("/i/".length);
}
async function patchUser(
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
  body: unknown,
) {
  const r = await api(srv, `/api/users/${name}`, {
    method: "PATCH",
    session: owner.rawSessionId,
    body,
  });
  expect(r.status).toBe(200);
}
async function signIn(srv: TestServer, p: OidcTestProvider): Promise<Browser> {
  const b = new Browser(srv);
  await b.signIn(p);
  return b;
}
// Files whose write fails until the returned function runs.
function blockWrites(srv: TestServer, files: string[]): () => void {
  const inTheWay = files.map((file) => join(srv.stateRoot, `${file}.tmp`));
  for (const path of inTheWay) mkdirSync(path);
  return () => inTheWay.forEach((path) => rmdirSync(path));
}
const LINKS = "company-sign-in/links.json";
const TOKENS = "company-sign-in/refresh-tokens.json";

// Olga, an owner with a company account, made a link for Bo.
async function withOlga(...others: string[]) {
  const made = await connectedOffice(["Olga", ...others]);
  await patchUser(made.srv, made.owner, "Olga", { role: "owner" });
  await made.srv.seedMember("Bo");
  const bo = await ownerLink(made.srv, made.sessions.Olga, "Bo");
  return { ...made, olga: made.sessions.Olga, bo };
}

describe("a refusal", () => {
  it("ends every session and link of the person for good, and nobody else's", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Bo", "Anna"]);
    const phone = await signIn(srv, p);
    expect(phone.user()).toBe("Anna");
    await setEmail(srv, owner, "Anna", "anna.new@acme.example");
    const confirm = tokenOf(mailsTo("anna.new@acme.example", "confirm")[0]);
    const confirms = async (b: Browser) =>
      (await (await b.get(`/i/${confirm}`)).text()).includes("/auth/accept");
    expect(await confirms(phone)).toBe(true);
    const socket = await srv.connectWs(sessions.Anna);

    p.endRefreshTokensOf("anna");
    await turnAfter(16);
    expect([signedIn(sessions.Anna), phone.user()]).toEqual([null, null]);
    expect(signedIn(sessions.Bo)).toBe("Bo");
    await until(() => socket.raw.readyState === WebSocket.CLOSED);

    // Nor does it end with the switch.
    await putEnabled(srv, owner, false);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    await putEnabled(srv, owner, true);

    // Neither here nor after a restart does the sign-in bring them back.
    for (const when of ["here", "after a restart"]) {
      const at = when === "here" ? srv : (fx.server = await srv.restart());
      const back = await signIn(at, p);
      expect(back.user()).toBe("Anna");
      expect([signedIn(sessions.Anna), signedIn(phone.session)]).toEqual([
        null,
        null,
      ]);
      expect(await confirms(back)).toBe(false);
    }
  });

  // A rename must not hide a link, and rows from before the maker's id have
  // only the name.
  it.each(["a new name", "rows of an earlier version"])(
    "ends the links that the person made for others, with %s",
    async (what) => {
      const { srv: before, owner, p, olga, bo } = await withOlga();
      await before.seedMember("Cleo");
      await before.seedMember("Dana");
      const address = "cleo@acme.example";
      await setEmail(before, { ...owner, rawSessionId: olga }, "Cleo", address);
      const cleo = tokenOf(mailsTo(address, "confirm")[0]);
      const dana = await ownerLink(before, owner.rawSessionId, "Dana");
      let srv = before;
      if (what === "a new name")
        await patchUser(srv, owner, "Olga", { name: "Olga Keller" });
      else
        srv = fx.server = await before.restart({
          beforeBoot: () => {
            const file = join(before.stateRoot, "invites.json");
            const rows = JSON.parse(readFileSync(file, "utf8")) as Record<
              string,
              { createdById?: string }
            >;
            for (const row of Object.values(rows)) delete row.createdById;
            writeFileSync(file, JSON.stringify(rows));
          },
        });
      p.endRefreshTokensOf("olga");
      await turnAfter(16);
      expect(signedIn(olga)).toBeNull();
      srv = fx.server = await srv.restart();
      expect([await opens(srv, bo), await opens(srv, cleo)]).toEqual([
        null,
        null,
      ]);
      expect(await opens(srv, dana)).toBe("Dana");
    },
  );

  // One of the two writes is enough: a member without a token is on hold.
  it.each([
    [LINKS, "hold"],
    [TOKENS, "refused"],
  ] as const)(
    "holds when %s cannot be written and the office restarts",
    async (file, standing) => {
      const { srv: before, p, sessions } = await connectedOffice(["Anna"]);
      const unblock = blockWrites(before, [file]);
      p.faults = REFUSED;
      await turnAfter(16);
      expect(signedIn(sessions.Anna)).toBeNull();
      unblock();
      const srv = (fx.server = await before.restart());
      expect(companyStanding(idOf("Anna"))).toBe(standing);
      p.faults = {};
      expect((await signIn(srv, p)).user()).toBe("Anna");
      expect(signedIn(sessions.Anna)).toBeNull();
    },
  );

  it("closes with a full disk too, and writes all of it later", async () => {
    const { srv: before, p, olga, bo } = await withOlga();
    const unblock = blockWrites(before, [
      LINKS,
      TOKENS,
      "sessions.json",
      "invites.json",
    ]);
    p.faults = REFUSED;
    await turnAfter(16);
    expect(companyStanding(idOf("Olga"))).toBe("refused");
    expect([signedIn(olga), await opens(before, bo)]).toEqual([null, null]);
    unblock();
    await companyCheckTurn();
    const srv = (fx.server = await before.restart());
    expect(companyStanding(idOf("Olga"))).toBe("refused");
    expect(heldTokens(srv, p, "olga")).toEqual([]);
    p.faults = {};
    expect((await signIn(srv, p)).user()).toBe("Olga");
    expect([signedIn(olga), await opens(srv, bo)]).toEqual([null, null]);
  });

  // Their sign-in ends the refusal, and a restart would then open what the
  // refusal ended. Nobody else waits for the disk.
  it("takes no sign-in of the person until what ended is saved, and everybody else's", async () => {
    const { srv: before, p, bo } = await withOlga("Anna");
    const unblock = blockWrites(before, ["invites.json"]);
    p.endRefreshTokensOf("olga");
    await turnAfter(16);
    expect(companyStanding(idOf("Olga"))).toBe("refused");
    expect((await signIn(before, p)).user()).toBe("Anna");
    p.person = staff("olga");
    expect((await signIn(before, p)).user()).toBeNull();
    expect(companyStanding(idOf("Olga"))).toBe("refused");
    unblock();
    expect((await signIn(before, p)).user()).toBe("Olga");
    const srv = (fx.server = await before.restart());
    expect(await opens(srv, bo)).toBeNull();
  });

  // A stop came between the record and the sessions. What ends the refusal
  // can come before the next turn, and is then the first to read the records.
  it.each([
    ["at the start", "a sign-in"],
    ["when damaged records are put back", "a sign-in"],
    ["before the first turn with good records", "a sign-in"],
    ["before the first turn with good records", "a link of the admin socket"],
  ])(
    "ends again %s what was not saved, and %s opens none of it",
    async (when, way) => {
      const { srv: before, p, olga, bo } = await withOlga();
      const file = (name: string) => join(before.stateRoot, name);
      const old = ["sessions.json", "invites.json"].map(
        (name) => [file(name), readFileSync(file(name), "utf8")] as const,
      );
      p.endRefreshTokensOf("olga");
      await turnAfter(16);
      const good = readFileSync(file(LINKS), "utf8");
      const srv = (fx.server = await before.restart({
        beforeBoot: () => {
          for (const [path, text] of old) writeFileSync(path, text);
          if (when !== "at the start")
            writeFileSync(file(LINKS), good.slice(0, -10));
        },
      }));
      startChecks();
      await companyCheckTurn();
      if (when !== "at the start") {
        expect(companyStanding(idOf("Olga"))).toBe("hold");
        writeFileSync(file(LINKS), good);
      }
      if (when !== "before the first turn with good records") {
        await companyCheckTurn();
        expect(companyStanding(idOf("Olga"))).toBe("refused");
        expect(await opens(srv, bo)).toBeNull();
      }
      const back =
        way === "a sign-in"
          ? await signIn(srv, p)
          : await accept(srv, await adminLink("Olga"));
      expect(back.user()).toBe("Olga");
      await companyCheckTurn();
      expect([signedIn(olga), await opens(srv, bo)]).toEqual([null, null]);
    },
  );
});

// With the wiring of the office that runs.
it("closes the open pages of a member on hold, and their session works again after it", async () => {
  const { srv, owner, p, sessions } = await connectedOffice(["Anna"]);
  startOfficeCompanyChecks();
  await companyCheckTurn();
  const anna = await srv.connectWs(sessions.Anna);
  const own = await srv.connectWs(owner.rawSessionId);
  p.faults = { down: "all" };
  await turnAfter(25 * HOUR);
  await until(() => anna.raw.readyState === WebSocket.CLOSED);
  expect(own.raw.readyState).toBe(WebSocket.OPEN);
  p.faults = {};
  await turnAfter(2);
  expect(signedIn(sessions.Anna)).toBe("Anna");
});

describe("a link of the admin socket", () => {
  it.each(["refused", "hold"] as const)(
    "opens a member who is %s by its use, and they need no company account then",
    async (standing) => {
      const { srv: before, owner, p } = await connectedOffice(["Anna"]);
      // Made before the pause, that must not end it.
      const token = await adminLink("Anna");
      if (standing === "refused") p.endRefreshTokensOf("anna");
      else p.faults = { down: "all" };
      await turnAfter(standing === "refused" ? 16 : 25 * HOUR);
      expect(companyStanding(idOf("Anna"))).toBe(standing);
      const b = await accept(before, token);
      expect(b.user()).toBe("Anna");
      expect(heldTokens(before, p, "anna")).toEqual([]);
      const srv = (fx.server = await before.restart());
      p.requests.length = 0;
      await turnAfter(30 * HOUR);
      expect(p.requests).toEqual([]);
      expect(b.user()).toBe("Anna");
      const link = await ownerLink(srv, owner.rawSessionId, "Anna");
      expect(await opens(srv, link)).toBe("Anna");
    },
  );

  // Its session is then like any other: no way around a hold.
  it.each(["hidden", "off"])(
    "marks nobody while company sign-in is %s",
    async (how) => {
      const { srv, owner, p } = await liveOffice();
      await srv.seedMember("Anna");
      const turn = async (on: boolean) => {
        if (how === "hidden") _testSetCompanySignInReady(on);
        else expect((await putEnabled(srv, owner, on)).status).toBe(200);
      };
      await turn(false);
      const b = await accept(srv, await adminLink("Anna"));
      expect(b.user()).toBe("Anna");
      await turn(true);
      const records = storedFiles(srv).find(({ path }) => path === LINKS);
      expect(records?.text).toContain("members");
      expect(records?.text).not.toContain(idOf("Anna"));

      p.person = staff("anna");
      await connect(srv, b.session, "Anna", p);
      later(25 * HOUR);
      expect(b.user()).toBeNull();
    },
  );
});

it("reports each change of a standing once, whatever made it", async () => {
  const { srv, owner, p } = await connectedOffice(["Bo", "Anna"]);
  // Bo has the mark, so nothing changes for them.
  await accept(srv, await adminLink("Bo"));
  const changes = startChecks();
  await companyCheckTurn();
  expect(changes).toEqual([]);
  const since = async (act: () => Promise<unknown>) => {
    changes.length = 0;
    await act();
    return [...changes];
  };

  p.faults = { down: "token" };
  expect(await since(() => turnAfter(25 * HOUR))).toEqual([
    ["Anna", "open", "hold"],
  ]);
  expect(await since(() => turnAfter(2))).toEqual([]);
  expect(await since(() => putEnabled(srv, owner, false))).toEqual([
    ["Anna", "hold", "open"],
  ]);
  expect(await since(() => putEnabled(srv, owner, true))).toEqual([
    ["Anna", "open", "hold"],
  ]);
  p.faults = {};
  expect(await since(() => turnAfter(2))).toEqual([["Anna", "hold", "open"]]);
  p.faults = { down: "token" };
  expect(await since(() => turnAfter(25 * HOUR))).toEqual([
    ["Anna", "open", "hold"],
  ]);
  p.faults = {};
  expect(await since(() => signIn(srv, p))).toEqual([["Anna", "hold", "open"]]);
  p.endRefreshTokensOf("anna");
  expect(await since(() => turnAfter(16))).toEqual([
    ["Anna", "open", "refused"],
  ]);
  const token = await adminLink("Anna");
  expect(await since(() => accept(srv, token))).toEqual([
    ["Anna", "refused", "open"],
  ]);
});
