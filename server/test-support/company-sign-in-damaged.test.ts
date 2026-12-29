// Company sign-in, damaged files (task ab6183d8, part 2, slice 4): what the
// office says while it cannot read who has which account or the provider's
// values, and "Start with empty records".
//
// What this freezes:
//   - every page before a sign-in says so, offers no way in that does not work,
//     spends no link, and tells nobody who is a member;
//   - an owner who came by a link of the admin socket can remove anybody first,
//     another owner too;
//   - the reset forgets exactly what the owner was told, never a file that was
//     put back meanwhile, and what is not lost stays: a refused person stays
//     out when only the settings are gone;
//   - the damaged file stays beside the new one for 30 days.
//
// What a refusal ends again after good records is in
// company-sign-in-pause.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { officeAuditStore } from "../audit-store.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { COMPANY_PAGES } from "../company-sign-in/http.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { getUserByName } from "../users.ts";
import { hasEmailForm, sent, wallAndWait } from "./email-sign-in-fixture.ts";
import {
  Browser,
  SECRET,
  accept,
  account,
  adminSession,
  api,
  code,
  connectedOffice,
  fx,
  goLive,
  heldTokens,
  idOf,
  newProvider,
  notice,
  officePath,
  resetCompanyFixture,
  settings,
  signedIn,
  storedFiles,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import type { TestServer } from "./harness.ts";

const DAY = 24 * 60;
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const RECORDS = "links.json";
const SETTINGS = "settings.json";
type Damage = Record<string, "cut" | "gone">;
type Office = Awaited<ReturnType<typeof connectedOffice>>;

const fileOf = (srv: TestServer, name: string) =>
  join(srv.stateRoot, "company-sign-in", name);

async function started() {
  startOfficeCompanyChecks();
  await companyCheckTurn();
}
// The same office after a start with damaged files, and Morgan, who came in by
// a link of the admin socket.
async function damage(o: Office, files: Damage) {
  const good: Record<string, string> = {};
  const srv = (fx.server = await o.srv.restart({
    beforeBoot: () => {
      for (const [name, how] of Object.entries(files)) {
        const file = fileOf(o.srv, name);
        good[name] = readFileSync(file, "utf8");
        if (how === "gone") rmSync(file);
        else writeFileSync(file, good[name].slice(0, -10));
      }
    },
  }));
  await started();
  const admin = await adminSession(srv, "Morgan");
  expect(signedIn(admin)).toBe("Morgan");
  return {
    srv,
    admin,
    good,
    putBack: () => {
      for (const [name, text] of Object.entries(good))
        writeFileSync(fileOf(srv, name), text);
    },
  };
}
async function role(o: Office, name: string, to: "owner" | "member") {
  const r = await api(o.srv, `/api/users/${name}`, {
    method: "PATCH",
    session: o.owner.rawSessionId,
    body: { role: to },
  });
  expect(r.status).toBe(200);
}
const get = (srv: TestServer, session: string) =>
  api(srv, "/api/company-sign-in", { session });
const startEmpty = (srv: TestServer, session: string, body: unknown) =>
  api(srv, "/api/company-sign-in/start-empty", {
    method: "POST",
    session,
    body,
  });
const page = async (b: Browser, path: string) => {
  const res = await b.get(path);
  return { status: res.status, html: await res.text() };
};
const marked = (html: string, name: string) =>
  html.includes(`data-company-${name}`);
const hasButton = (html: string) => html.includes('href="/auth/company?');

// ---- Before a sign-in ----

describe("the pages before a sign-in", () => {
  it.each([RECORDS, SETTINGS])(
    "say that %s cannot be read, and offer nothing that does not work",
    async (name) => {
      const o = await connectedOffice(["Anna"], newProvider(), {
        switchOn: true,
      });
      sessionsOf(o).Bo = (await o.srv.seedMember("Bo")).rawSessionId;
      const link = async (path: string, session: string, body?: unknown) => {
        const r = await api(o.srv, path, { method: "POST", session, body });
        expect(r.status).toBeLessThan(300);
        return officePath(r.body.url as string)!;
      };
      const links = [
        await link("/api/invites", o.owner.rawSessionId, {
          userId: idOf("Bo"),
        }),
        await link("/api/invites/self", o.sessions.Bo),
      ];
      const walls = ["/", "/auth/app?app=hello&r=%2F"];
      const seen = async (srv: TestServer, path: string) => {
        const { html } = await page(new Browser(srv), path);
        return [
          marked(html, "unreadable"),
          hasButton(html),
          hasEmailForm(html),
        ];
      };
      for (const path of walls)
        expect([path, await seen(o.srv, path)]).toEqual([
          path,
          [false, true, true],
        ]);

      const { srv, putBack } = await damage(o, { [name]: "cut" });
      for (const path of walls)
        expect([path, await seen(srv, path)]).toEqual([
          path,
          [true, false, false],
        ]);
      for (const path of links) {
        const { status, html } = await page(new Browser(srv), path);
        // The page of the records, not of a link that nobody knows.
        expect(status).toBe(COMPANY_PAGES.records);
        expect(html).not.toContain("/auth/accept");
        const b = await accept(srv, path.slice("/i/".length));
        expect(b.user()).toBeNull();
      }
      // The same words for a member and a stranger, and no mail to either.
      sent.length = 0;
      const [member, stranger] = await Promise.all(
        ["morgan@example.com", "nobody@example.com"].map(async (email) => {
          const res = await srv.http("/auth/email-link", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ email }).toString(),
            redirect: "manual",
          });
          return [res.status, await res.text()];
        }),
      );
      expect(member).toEqual(stranger);
      expect(member[0]).toBeGreaterThanOrEqual(400);
      await wallAndWait(srv, "morgan@example.com");
      expect(sent).toEqual([]);

      // No restart, and no link was spent.
      putBack();
      await companyCheckTurn();
      for (const path of walls)
        expect([path, await seen(srv, path)]).toEqual([
          path,
          [false, true, true],
        ]);
      for (const path of links)
        expect((await accept(srv, path.slice("/i/".length))).user()).toBe("Bo");
    },
  );

  it("tell only a browser with a session on hold that its account was not confirmed", async () => {
    const o = await connectedOffice(["Anna", "Cleo"]);
    await started();
    o.p.endRefreshTokensOf("cleo");
    await turnAfter(16);
    expect(companyStanding(idOf("Cleo"))).toBe("refused");
    o.p.faults = { down: "all" };
    await turnAfter(DAY + 1);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    const says = async (b: Browser) => {
      const { html } = await page(b, "/");
      return [marked(html, "hold"), hasButton(html)];
    };
    const anna = new Browser(o.srv, o.sessions.Anna);
    expect(await says(anna)).toEqual([true, true]);
    // Neither a stranger nor a person who was refused.
    expect(await says(new Browser(o.srv))).toEqual([false, true]);
    expect(await says(new Browser(o.srv, o.sessions.Cleo))).toEqual([
      false,
      true,
    ]);
    o.p.faults = {};
    await turnAfter(2);
    expect(anna.user()).toBe("Anna");
  });
});
const sessionsOf = (o: Office): Record<string, string> => o.sessions;

// ---- While the records cannot be read ----

it("an owner of the admin socket hears of it, and can remove or demote another owner first", async () => {
  const o = await connectedOffice(["Olga", "Omar", "Bo"]);
  await role(o, "Olga", "owner");
  await role(o, "Omar", "owner");
  const { srv, admin } = await damage(o, { [RECORDS]: "cut" });
  expect(await notice(srv, admin)).toEqual({ kind: "records-damaged" });
  // A member can do nothing about it.
  expect(await notice(srv, await adminSession(srv, "Bo"))).toBeNull();

  const removed = await api(srv, "/api/users/Olga", {
    method: "DELETE",
    session: admin,
  });
  expect([removed.status < 300, code(removed)]).toEqual([true, undefined]);
  expect(getUserByName("Olga")).toBeFalsy();
  const demote = (name: string) =>
    api(srv, `/api/users/${name}`, {
      method: "PATCH",
      session: admin,
      body: { role: "member" },
    });
  expect((await demote("Omar")).status).toBe(200);
  const last = await demote("Morgan");
  expect([last.status, code(last)]).toEqual([409, "last_owner"]);
});

// ---- Start with empty records ----

it.each([RECORDS, SETTINGS])(
  "with %s, no mark and no second switch changes",
  async (name) => {
    const o = await connectedOffice(["Anna"]);
    const put = (
      srv: TestServer,
      session: string,
      path: string,
      body?: object,
    ) => api(srv, path, { method: "PUT", session, body });
    const mark = (who: string) => `/api/users/${who}/company-account/mark`;
    const only = "/api/company-sign-in/only-company";
    const { rawSessionId } = o.owner;
    expect((await put(o.srv, rawSessionId, mark("Morgan"))).status).toBe(204);
    expect((await put(o.srv, rawSessionId, only, { on: true })).status).toBe(
      200,
    );
    const { srv, admin, putBack } = await damage(o, { [name]: "cut" });
    const before = storedFiles(srv);
    for (const r of [
      await put(srv, admin, only, { on: true }),
      await put(srv, admin, only, { on: false }),
      await put(srv, admin, mark("Anna")),
      await api(srv, mark("Morgan"), { method: "DELETE", session: admin }),
    ])
      expect([r.status, code(r)]).toEqual([503, "records_unreadable"]);
    expect(storedFiles(srv)).toEqual(before);
    putBack();
    await companyCheckTurn();
    expect((await get(srv, admin)).body).toMatchObject({
      onlyCompany: true,
      marked: [{ username: "Morgan", owner: true, refused: false }],
    });
  },
);

describe("Start with empty records", () => {
  it.each<[string, Damage, { records: boolean; settings: boolean }]>([
    ["the records", { [RECORDS]: "cut" }, { records: true, settings: false }],
    [
      "records that are gone",
      { [RECORDS]: "gone" },
      { records: true, settings: false },
    ],
    ["the settings", { [SETTINGS]: "cut" }, { records: false, settings: true }],
    [
      "both",
      { [RECORDS]: "cut", [SETTINGS]: "cut" },
      { records: true, settings: true },
    ],
    // Only the settings say whether there were any.
    [
      "the settings, with no records",
      { [RECORDS]: "gone", [SETTINGS]: "cut" },
      { records: true, settings: true },
    ],
  ])(
    "takes %s, only as the page names it, in one click",
    async (_n, files, want) => {
      const o = await connectedOffice(["Anna"]);
      const { srv, admin } = await damage(o, files);
      const r = await get(srv, admin);
      expect([r.status, code(r)]).toEqual([503, "records_unreadable"]);
      expect((r.body.error as { damaged?: unknown }).damaged).toEqual(want);

      const before = storedFiles(srv);
      const body = Object.fromEntries(
        Object.entries(want).filter(([, lost]) => lost),
      );
      for (const wrong of [
        { records: true },
        { settings: true },
        { records: true, settings: true },
      ]) {
        if (Bun.deepEquals(wrong, body)) continue;
        const no = await startEmpty(srv, admin, wrong);
        expect([wrong, no.status, code(no)]).toEqual([wrong, 409, "changed"]);
      }
      const none = await startEmpty(srv, admin, {});
      expect([none.status, code(none)]).toEqual([422, "invalid_request"]);
      expect(storedFiles(srv)).toEqual(before);

      const yes = await startEmpty(srv, admin, body);
      expect(yes.status).toBe(200);
      // The switch is in the settings.
      expect(yes.body.enabled).toBe(!want.settings);
      expect((await get(srv, admin)).body).toEqual(yes.body);
      expect(signedIn(admin)).toBe("Morgan");
      expect(await notice(srv, admin)).toBeNull();
      // Each damaged file is still there, for its owner only.
      const kept = storedFiles(srv).filter((f) => f.path.endsWith(".damaged"));
      expect(
        kept.map((f) => [f.path.split("/").at(-1), f.mode, f.text]),
      ).toEqual(
        Object.entries(files)
          .filter(([, how]) => how === "cut")
          .map(([name]) => [
            `${name}.damaged`,
            0o600,
            before.find((f) => f.path.endsWith(`/${name}`))!.text,
          ]),
      );
      const { items } = officeAuditStore().list({
        operation: "companySignIn.startEmpty",
        limit: 10,
      });
      const done = items.filter((row) => row.fields.length > 0).at(0);
      expect([...(done?.fields ?? [])].sort()).toEqual(
        Object.keys(body).sort(),
      );
      // And it stays so.
      const again = (fx.server = await srv.restart());
      expect((await get(again, admin)).status).toBe(200);
      // Records that go after it are missed again.
      const lost = (fx.server = await again.restart({
        beforeBoot: () => rmSync(fileOf(again, RECORDS)),
      }));
      expect((await get(lost, admin)).status).toBe(503);
    },
  );

  it("loses nothing when the file was put back meanwhile", async () => {
    const o = await connectedOffice(["Anna"]);
    const { srv, admin, good, putBack } = await damage(o, {
      [RECORDS]: "cut",
    });
    putBack();
    // Before anything else reads it.
    const r = await startEmpty(srv, admin, { records: true });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(readFileSync(fileOf(srv, RECORDS), "utf8")).toBe(good[RECORDS]);
    expect(companyStanding(idOf("Anna"))).toBe("open");
    expect(signedIn(o.sessions.Anna)).toBe("Anna");
  });

  it("forgets accounts and pauses with the records, and no refresh token stays", async () => {
    const o = await connectedOffice(["Anna", "Bea"]);
    o.p.endRefreshTokensOf("anna");
    await turnAfter(16);
    const { srv, admin } = await damage(o, { [RECORDS]: "cut" });
    expect(companyStanding(idOf("Bea"))).toBe("hold");
    expect((await startEmpty(srv, admin, { records: true })).status).toBe(200);
    expect(heldTokens(srv, o.p, "bea")).toEqual([]);
    expect([companyStanding(idOf("Anna")), signedIn(o.sessions.Bea)]).toEqual([
      "open",
      "Bea",
    ]);
    expect(await account(srv, o.sessions.Bea, "Bea")).toMatchObject({
      available: true,
      connected: false,
    });
    // The sessions of the refusal ended for good.
    expect(signedIn(o.sessions.Anna)).toBeNull();
  });

  it("keeps the accounts and every refusal with the settings, and drops the client secret", async () => {
    const o = await connectedOffice(["Olga", "Anna", "Bea"]);
    await role(o, "Olga", "owner");
    await started();
    for (const sub of ["olga", "anna"]) o.p.endRefreshTokensOf(sub);
    await turnAfter(16);
    const pauses = () =>
      officeAuditStore()
        .list({ operation: "companyAccount.pause", limit: 50 })
        .items.filter((row) => row.targets[0] === idOf("Anna")).length;
    expect(pauses()).toBe(1);
    const { srv } = await damage(o, { [SETTINGS]: "cut" });
    // Olga is refused, and the admin socket let her in.
    const olga = await adminSession(srv, "Olga");
    const anna = await srv.connectWs(await adminSession(srv, "Anna"));
    expect((await startEmpty(srv, olga, { settings: true })).status).toBe(200);
    await companyCheckTurn();
    expect(signedIn(olga)).toBe("Olga");
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    await until(() => anna.raw.readyState === WebSocket.CLOSED);
    // The log has that pause already.
    expect(pauses()).toBe(1);
    expect(signedIn(o.sessions.Bea)).toBe("Bea");
    expect((await account(srv, o.sessions.Bea, "Bea")).connected).toBe(true);
    for (const { path, text } of storedFiles(srv))
      expect([path, text.includes(SECRET)]).toEqual([path, false]);

    // The same values again: nobody signs in again.
    const owner = { ...o.owner, rawSessionId: olga };
    o.p.person = { sub: "it-admin", email: "it-admin@acme.example" };
    await goLive(srv, owner, o.p);
    o.p.requests.length = 0;
    await turnAfter(16);
    expect(o.p.seen("token")).toHaveLength(1);
    expect(companyStanding(idOf("Bea"))).toBe("open");
    expect(companyStanding(idOf("Anna"))).toBe("refused");
  });

  it("does not mark an owner who can come in with their company account", async () => {
    const o = await connectedOffice(["Olga"]);
    await role(o, "Olga", "owner");
    const { srv } = await damage(o, { [SETTINGS]: "cut" });
    const olga = await adminSession(srv, "Olga");
    expect((await startEmpty(srv, olga, { settings: true })).status).toBe(200);
    expect(signedIn(olga)).toBe("Olga");
    expect((await account(srv, olga, "Olga")).connected).toBe(true);
  });

  it("opens nobody when the disk is full, and works at the next click", async () => {
    const o = await connectedOffice(["Anna"]);
    const { srv, admin } = await damage(o, { [RECORDS]: "cut" });
    const inTheWay = `${fileOf(srv, RECORDS)}.tmp`;
    mkdirSync(inTheWay);
    const r = await startEmpty(srv, admin, { records: true });
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect((await get(srv, admin)).status).toBe(503);
    rmdirSync(inTheWay);
    expect((await startEmpty(srv, admin, { records: true })).status).toBe(200);
    expect(
      (await settings(srv, { ...o.owner, rawSessionId: admin })).enabled,
    ).toBe(true);
  });

  it("drops the damaged file after 30 days", async () => {
    const o = await connectedOffice(["Anna"]);
    const { srv, admin } = await damage(o, { [RECORDS]: "cut" });
    expect((await startEmpty(srv, admin, { records: true })).status).toBe(200);
    const copy = `${fileOf(srv, RECORDS)}.damaged`;
    expect(statSync(copy).size).toBeGreaterThan(0);
    await turnAfter(29 * DAY);
    expect(existsSync(copy)).toBe(true);
    await turnAfter(2 * DAY);
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(fileOf(srv, RECORDS))).toBe(true);
  });
});

// Who writes first after the files are good again must not report a refusal
// once more: the turn ends what the refused person still has, and then reports.
it("a file that is put back brings no second pause in the audit log, whatever comes first", async () => {
  const o = await connectedOffice(["Anna", "Bea"]);
  await started();
  o.p.endRefreshTokensOf("anna");
  await turnAfter(16);
  const { srv, putBack } = await damage(o, { [RECORDS]: "cut" });
  const anna = await srv.connectWs(await adminSession(srv, "Anna"));
  putBack();
  o.p.person = o.people.Bea;
  const b = new Browser(srv);
  await b.signIn(o.p);
  expect(b.user()).toBe("Bea");
  await companyCheckTurn();
  await until(() => anna.raw.readyState === WebSocket.CLOSED);
  const rows = officeAuditStore()
    .list({ operation: "companyAccount.pause", limit: 50 })
    .items.filter((row) => row.targets[0] === idOf("Anna"));
  expect(rows).toHaveLength(1);
});
