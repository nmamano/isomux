// Company sign-in, what waits when a pause begins (task ab6183d8, part 2,
// slice 2): links that the member made for others, a request that was allowed
// and writes after it, an open read, and the jobs of a changed standing.
//
// The credentials of the member are in company-sign-in-ways.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { ApiTokenOwnerGoneError, mintApiToken } from "../api-tokens.ts";
import {
  INVITE_TTL_MS,
  callerLive,
  isSessionGone,
  mintInvite,
  validateSession,
} from "../auth.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import {
  runStandingJobs,
  startOfficeCompanyChecks,
} from "../company-sign-in/office-checks.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import {
  accept,
  adminLink,
  api,
  connectedOffice,
  fx,
  idOf,
  officePath,
  resetCompanyFixture,
  startChecks,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  acceptForm,
  mailsTo,
  setEmail,
  tokenOf,
} from "./email-sign-in-fixture.ts";
import { captureConsole, linesOf, restoreConsole } from "./console-lines.ts";
import type { TestServer } from "./harness.ts";

const DAY = 24 * 60;
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);
afterEach(restoreConsole);

// Olga, an owner with a company account.
async function withOlga(...others: string[]) {
  const o = await connectedOffice(["Olga"]);
  const r = await api(o.srv, "/api/users/Olga", {
    method: "PATCH",
    session: o.owner.rawSessionId,
    body: { role: "owner" },
  });
  expect(r.status).toBe(200);
  const own: Record<string, string> = {};
  for (const name of others)
    own[name] = (await o.srv.seedMember(name)).rawSessionId;
  return { ...o, own, olga: idOf("Olga"), session: o.sessions.Olga };
}
async function linkFor(srv: TestServer, session: string, name: string) {
  const r = await api(srv, "/api/invites", {
    method: "POST",
    session,
    body: { userId: idOf(name) },
  });
  expect(r.status).toBeLessThan(300);
  return officePath(r.body.url as string)!.slice("/i/".length);
}

describe("links that a member on hold made for others", () => {
  // A new name must not hide a link, and rows from before the maker's id have
  // only the name.
  it.each(["of a maker with a new name", "of an earlier version"])(
    "wait, and work again after it: rows %s",
    async (rows) => {
      const {
        srv: before,
        owner,
        p,
        own,
        olga,
        session,
      } = await withOlga("Bo", "Cleo", "Dana", "Eve");
      const bo = await linkFor(before, session, "Bo");
      const eve = await linkFor(before, owner.rawSessionId, "Eve");
      const confirm = async (name: string) => {
        const address = `${name.toLowerCase()}@acme.example`;
        await setEmail(
          before,
          { ...owner, rawSessionId: session },
          name,
          address,
        );
        return tokenOf(mailsTo(address, "confirm")[0]);
      };
      const cleo = await confirm("Cleo");
      const dana = await confirm("Dana");
      let srv = before;
      if (rows === "of an earlier version")
        srv = fx.server = await before.restart({
          beforeBoot: () => {
            const file = join(before.stateRoot, "invites.json");
            const all = JSON.parse(readFileSync(file, "utf8")) as Record<
              string,
              { createdById?: string }
            >;
            for (const row of Object.values(all)) delete row.createdById;
            writeFileSync(file, JSON.stringify(all));
          },
        });
      else {
        const r = await api(srv, "/api/users/Olga", {
          method: "PATCH",
          session: owner.rawSessionId,
          body: { name: "Olga Keller" },
        });
        expect(r.status).toBe(200);
      }
      const opens = async (token: string) => (await accept(srv, token)).user();

      p.faults = { down: "all" };
      await turnAfter(DAY + 1);
      expect(companyStanding(olga)).toBe("hold");
      expect([await opens(bo), await opens(cleo)]).toEqual([null, null]);
      // One of an owner who is open.
      expect(await opens(eve)).toBe("Eve");
      // It lets nobody in: Dana is signed in already.
      await acceptForm(srv, dana, own.Dana);
      expect(getMemberEmail(idOf("Dana"))?.confirmedAt).toBeNumber();

      p.faults = {};
      await turnAfter(2);
      expect(companyStanding(olga)).toBe("open");
      expect([await opens(bo), await opens(cleo)]).toEqual(["Bo", "Cleo"]);
    },
  );
});

// The request was allowed before the pause; its write comes after.
it.each(["hold", "refused"])(
  "a request that waited makes no new way in: %s",
  async (standing) => {
    const { p, olga, owner } = await withOlga("Bo");
    const morgan = idOf(owner.username);
    const mint = async (by: string, kind: "owner" | "confirm") => {
      const r = await mintInvite({
        userId: idOf("Bo"),
        kind,
        createdBy: by === olga ? "Olga" : owner.username,
        createdById: by,
        ttlMs: INVITE_TTL_MS,
        // An agent or an API token of the member asks: there is no session.
        callerSessionIdHash: null,
      });
      return r.ok ? "made" : r.code;
    };
    const token = () =>
      mintApiToken({ userId: olga, name: "CI", expiresInDays: 30 });
    const tries = async () => [
      await mint(olga, "owner"),
      await mint(olga, "confirm"),
      callerLive(olga, null),
      await token().then(
        () => "made",
        (err: unknown) => err instanceof ApiTokenOwnerGoneError,
      ),
    ];
    expect(await tries()).toEqual(["made", "made", true, "made"]);
    if (standing === "hold") p.faults = { down: "all" };
    else p.endRefreshTokensOf("olga");
    await turnAfter(standing === "hold" ? DAY + 1 : 16);
    expect(companyStanding(olga)).toBe(standing as "hold");
    expect(await tries()).toEqual([
      "CALLER_SIGNED_OUT",
      "CALLER_SIGNED_OUT",
      false,
      true,
    ]);
    expect([await mint(morgan, "owner"), callerLive(morgan, null)]).toEqual([
      "made",
      true,
    ]);
  },
);

it("a read that waits for replies ends when the pause begins", async () => {
  const { srv, p, session } = await withOlga();
  startOfficeCompanyChecks();
  await companyCheckTurn();
  const { token } = (
    await api(srv, "/api/me/api-tokens", {
      method: "POST",
      session,
      body: { name: "CI", expiresInDays: 30 },
    })
  ).body as { token: string };
  const client = new Client({ name: "waiting-test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}`, Connection: "close" },
      },
    }),
  );
  let answer = "waits";
  const read = client
    .callTool({
      name: "read_replies",
      arguments: { after: 0, waitSeconds: 25 },
    })
    .then(
      (r) => void (answer = r.isError ? "refused" : "answered"),
      () => void (answer = "refused"),
    );
  await Bun.sleep(200);
  expect(answer).toBe("waits");
  p.endRefreshTokensOf("olga");
  await turnAfter(16);
  await until(() => answer !== "waits");
  expect(answer).toBe("refused");
  await read;
  await client.close().catch(() => {});
});

it("the first good read of the records closes also what a hold before it left open", async () => {
  const { srv: before, p } = await connectedOffice(["Anna"]);
  p.faults = { down: "all" };
  await turnAfter(DAY + 1);
  const file = join(before.stateRoot, "company-sign-in/links.json");
  const good = readFileSync(file, "utf8");
  const srv = (fx.server = await before.restart({
    beforeBoot: () => writeFileSync(file, good.slice(0, -10)),
  }));
  startOfficeCompanyChecks();
  await companyCheckTurn();
  // The use of the link could not give the mark, so its session counts only
  // while the records cannot be read.
  const b = await accept(srv, await adminLink("Anna"));
  expect(b.user()).toBe("Anna");
  const page = await srv.connectWs(b.session);
  writeFileSync(file, good);
  await companyCheckTurn();
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect(b.user()).toBeNull();
  await until(() => page.raw.readyState === WebSocket.CLOSED);
});

it("a member who was on hold because the records could not be read is reported as open at the first good read", async () => {
  const { srv: before } = await connectedOffice(["Anna", "Bea"]);
  const file = join(before.stateRoot, "company-sign-in/links.json");
  const good = readFileSync(file, "utf8");
  fx.server = await before.restart({
    beforeBoot: () => writeFileSync(file, good.slice(0, -10)),
  });
  const changes = startChecks();
  await companyCheckTurn();
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  writeFileSync(file, good);
  await companyCheckTurn();
  const opened = changes.filter(([, , now]) => now === "open");
  expect(opened.map(([name]) => name).sort()).toEqual([
    "Anna",
    "Bea",
    "Morgan",
  ]);
  expect(companyStanding(idOf("Anna"))).toBe("open");
});

it("a session is gone when it ended, not on a hold", async () => {
  const { p, sessions } = await connectedOffice(["Anna"]);
  const anna = validateSession(sessions.Anna)!.sessionIdHash;
  expect(isSessionGone(anna)).toBe(false);
  p.faults = { down: "all" };
  await turnAfter(DAY + 1);
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect(isSessionGone(anna)).toBe(false);
  // The hold goes on until after the session's own end.
  await turnAfter(400 * DAY);
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect([isSessionGone(anna), isSessionGone("0".repeat(64))]).toEqual([
    true,
    true,
  ]);
});

it("every job of a changed standing runs, whatever another one does", async () => {
  const lines = captureConsole();
  const seen: unknown[] = [];
  runStandingJobs(
    {
      throws: () => {
        throw new Error("first");
      },
      rejects: () => Promise.reject(new Error("second")),
      works: (userId, now) => void seen.push([userId, now]),
    },
    "member-1",
    "refused",
  );
  // An unhandled rejection would end the process here.
  await Bun.sleep(1);
  expect(seen).toEqual([["member-1", "refused"]]);
  // The error after the first line can quote this file.
  const heads = linesOf(lines, "[company-sign-in]").map(
    (line) => line.split("\n")[0],
  );
  expect(heads).toEqual([
    expect.stringContaining("throws"),
    expect.stringContaining("rejects"),
  ]);
});
