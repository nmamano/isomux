// Company sign-in, the ways in during a pause (task ab6183d8, part 2, slice 2):
// how the office refuses. An API token hears why, what is open closes, and a
// device is never told to forget its pairing. That each way in is refused and
// what works again after the pause: access-ends-rights.test.ts, for every kind
// of access. Zero LLM.

import { afterEach, beforeAll, expect, it } from "bun:test";
import { officeAuditStore } from "../audit-store.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import {
  COMPUTER,
  EXTENSION,
  apiToken,
  appSession,
  asAnna,
  ok,
  pairing,
  pairingCode,
  stopTheApp,
  type Credential,
} from "./access-makers.ts";
import { spawnAgent } from "./app-host-test-kit.ts";
import {
  api,
  connectedOffice,
  idOf,
  later,
  newProvider,
  resetCompanyFixture,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { move, moveCode, pairedMove } from "./office-move-calls.ts";
import { mintAgentToken } from "../identity/tokens.ts";

type Office = Awaited<ReturnType<typeof connectedOffice>>;
interface Way {
  name: string;
  // Anna makes it, while she is open.
  make(o: Office): Promise<Credential>;
  onHold: unknown;
  refused: unknown;
  // How an open connection ends.
  ends?: unknown;
}

beforeAll(warmUp, 30_000);
afterEach(async () => {
  await stopTheApp();
  await resetCompanyFixture();
});

// An office has one move at a time: its code, or the new office that paired.
const waysWith = (theMove: Way): Way[] => [
  {
    name: "an app session",
    make: appSession,
    onHold: 302,
    refused: 302,
    ends: true,
  },
  {
    name: "an API token",
    make: apiToken,
    onHold: [401, "says why"],
    refused: [401, "says why"],
    ends: 1008,
  },
  {
    name: "a paired browser",
    make: (o) => pairing(o, EXTENSION),
    onHold: 1008,
    refused: 1008,
    ends: 1000,
  },
  {
    name: "a paired computer",
    make: (o) => pairing(o, COMPUTER),
    onHold: 1008,
    refused: 1008,
    ends: 1008,
  },
  // At a refusal the code is gone, as any wrong one.
  {
    name: "the pairing code of a browser",
    make: (o) => pairingCode(o, EXTENSION),
    onHold: 1008,
    refused: "refused 4003",
  },
  {
    name: "the pairing code of a computer",
    make: (o) => pairingCode(o, COMPUTER),
    onHold: 1008,
    refused: "refused 4003",
  },
  theMove,
];
const CODE: Way = {
  name: "an office move code",
  make: (o) => moveCode(o.srv, o.sessions.Anna),
  onHold: 403,
  refused: 403,
};
const PAIRED: Way = {
  name: "a new office that paired",
  make: (o) => pairedMove(o.srv, o.sessions.Anna),
  onHold: 401,
  refused: 401,
};

// Anna is an owner: only an owner moves the office.
async function annasOffice(): Promise<Office> {
  const o = await connectedOffice(["Anna"], newProvider(), {
    server: { startServer: { rescue: { move: move() } } },
  });
  await ok(
    api(o.srv, "/api/users/Anna", {
      method: "PATCH",
      session: o.owner.rawSessionId,
      body: { role: "owner", allowedRooms: [] },
    }),
  );
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return o;
}
// Each way with an open connection; the answer: how each refuses after `pause`.
async function answers(o: Office, ways: Way[], pause: () => Promise<void>) {
  const made: [Way, Credential, (() => Promise<unknown>) | undefined][] = [];
  for (const way of ways) {
    const it = await way.make(o);
    made.push([way, it, await it.connect?.()]);
  }
  await pause();
  const said: unknown[] = [];
  for (const [{ name }, it, ended] of made)
    said.push([name, await it.use(), await ended?.()]);
  return said;
}

it("on a hold each way is refused, and no device is told to forget its pairing", async () => {
  const o = await annasOffice();
  const ways = waysWith(CODE);
  // The codes live for some minutes only.
  o.p.faults = { down: "all" };
  await turnAfter(24 * 60 - 2);
  const said = await answers(o, ways, () => turnAfter(3));
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect(said).toEqual(ways.map((w) => [w.name, w.onHold, w.ends]));
});

it("at a refusal each way is refused at once, and only the codes read as unknown", async () => {
  const o = await annasOffice();
  const ways = waysWith(PAIRED);
  await turnAfter(16);
  later(14);
  const said = await answers(o, ways, async () => {
    o.p.endRefreshTokensOf("anna");
    await turnAfter(2);
  });
  expect(companyStanding(idOf("Anna"))).toBe("refused");
  expect(said).toEqual(ways.map((w) => [w.name, w.refused, w.ends]));
});

it("a refusal cancels the move with a line in the audit log", async () => {
  const o = await annasOffice();
  await moveCode(o.srv, o.sessions.Anna);
  const lines = () =>
    officeAuditStore().list({ operation: "office.cancelMove", limit: 10 })
      .items;
  expect(lines()).toHaveLength(0);
  o.p.endRefreshTokensOf("anna");
  await turnAfter(16);
  expect(lines().map((e) => e.actor.kind)).toEqual(["company_sign_in"]);
});

// The agent stays at work, and "unauthenticated" would read as a broken token.
it("an agent of a paused member hears why it can pair no device for them", async () => {
  const o = await connectedOffice(["Anna"]);
  startOfficeCompanyChecks();
  await companyCheckTurn();
  const { id } = await spawnAgent(o.srv, "Helper");
  const token = mintAgentToken(id, idOf("Anna"));
  const make = (bearer: string): Promise<unknown> =>
    Promise.all(
      ["/api/me/browser/pair", "/api/me/computer/pair"].map(async (path) => {
        const res = await fetch(`${o.srv.baseUrl}${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
            Connection: "close",
          },
          body: "{}",
        });
        const answer = (await res.json()) as { error?: { code: string } };
        return res.ok ? "made" : [res.status, answer.error?.code];
      }),
    );
  const all = (what: unknown) => [what, what];
  expect(await make(token)).toEqual(all("made"));
  o.p.faults = { down: "all" };
  await turnAfter(24 * 60 + 1);
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect(await make(token)).toEqual(all([403, "member_paused"]));
  expect(await make(`${token}x`)).toEqual(all([401, "unauthenticated"]));
  // The member's own browser learns nothing that its page does not say.
  const own = await asAnna(o, "POST", "/api/me/browser/pair", {});
  expect(own.status).toBe(401);
  o.p.faults = {};
  await turnAfter(2);
  expect(await make(token)).toEqual(all("made"));
});
