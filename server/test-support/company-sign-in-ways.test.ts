// Company sign-in, the ways in during a pause (task ab6183d8, part 2, slice 2).
//
// What this freezes, for each way in that has a credential of its own:
//   - it works while the member is open, through the office's real route or
//     socket;
//   - on a hold and at a refusal it does not, what is open closes, and a device
//     is never told to forget its pairing;
//   - after a hold the same credential works again, with nothing made anew;
//   - after a refusal and a new sign-in, a credential of a device works again,
//     and a session or a code does not.
// WAYS names every way in of rules.ts, so a new one without a case fails the
// type check. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { officeAuditStore } from "../audit-store.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import type { WayIn } from "../company-sign-in/rules.ts";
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
  Browser,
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
  owner?: true;
  // One use spends it.
  once?: true;
  // Anna makes it, while she is open.
  make(o: Office): Promise<Credential>;
  onHold: unknown;
  refused: unknown;
  // After a refusal and a new sign-in.
  after: unknown;
  // How an open connection ends.
  ends?: unknown;
}

beforeAll(warmUp, 30_000);
afterEach(async () => {
  await stopTheApp();
  await resetCompanyFixture();
});

// The session of the same way in, or the file that has its cases.
const WAYS: Record<WayIn, Way[] | string> = {
  session: "company-sign-in-check.test.ts and company-sign-in-pause.test.ts",
  terminal: "its frames come over the socket of a session",
  "sign-in-link": "company-sign-in-pause.test.ts",
  "device-link": "company-sign-in.test.ts",
  "confirm-link": "company-sign-in-pause.test.ts",
  "email-code": "company-sign-in.test.ts",
  "app-session": [
    {
      name: "an app session",
      make: appSession,
      onHold: 302,
      refused: 302,
      after: 302,
      ends: true,
    },
  ],
  "api-token": [
    {
      name: "an API token",
      make: apiToken,
      onHold: [401, "says why"],
      refused: [401, "says why"],
      after: "open",
      ends: 1008,
    },
  ],
  pairing: [
    {
      name: "a paired browser",
      make: (o) => pairing(o, EXTENSION),
      onHold: 1008,
      refused: 1008,
      after: "open",
      ends: 1000,
    },
    {
      name: "a paired computer",
      make: (o) => pairing(o, COMPUTER),
      onHold: 1008,
      refused: 1008,
      after: "open",
      ends: 1008,
    },
  ],
  // At a refusal the code is gone, as any wrong one.
  "pairing-code": [
    {
      name: "the pairing code of a browser",
      once: true,
      make: (o) => pairingCode(o, EXTENSION),
      onHold: 1008,
      refused: "refused 4003",
      after: "refused 4003",
    },
    {
      name: "the pairing code of a computer",
      once: true,
      make: (o) => pairingCode(o, COMPUTER),
      onHold: 1008,
      refused: "refused 4003",
      after: "refused 4003",
    },
  ],
  "move-code": [
    {
      name: "an office move code",
      owner: true,
      make: (o) => moveCode(o.srv, o.sessions.Anna),
      onHold: 403,
      refused: 403,
      after: 403,
    },
    {
      name: "a new office that paired",
      owner: true,
      make: (o) => pairedMove(o.srv, o.sessions.Anna),
      onHold: 401,
      refused: 401,
      after: 401,
    },
  ],
  schedule: "company-sign-in-work.test.ts",
  "scheduled-message": "company-sign-in-work.test.ts",
  webhook: "company-sign-in-work.test.ts",
  "chat-bridge": "company-sign-in-work.test.ts",
  push: "company-sign-in-work.test.ts",
};

async function annasOffice(way: Way): Promise<Office> {
  const o = await connectedOffice(["Anna"], newProvider(), {
    server: { startServer: { rescue: { move: move() } } },
  });
  if (way.owner)
    await ok(
      api(o.srv, "/api/users/Anna", {
        method: "PATCH",
        session: o.owner.rawSessionId,
        body: { role: "owner" },
      }),
    );
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return o;
}
// One that works, and an open connection with it.
async function made(o: Office, way: Way) {
  const first = await way.make(o);
  expect(await first.use()).toBe("open");
  const it = way.once ? await way.make(o) : first;
  const ended = await it.connect?.();
  expect(ended !== undefined).toBe(way.ends !== undefined);
  return { it, ended };
}

const cases = Object.values(WAYS).flatMap((ways) =>
  typeof ways === "string" ? [] : ways.map((way) => [way.name, way] as const),
);

describe("on a hold", () => {
  it.each(cases)("%s waits, and works again after it", async (_name, way) => {
    const o = await annasOffice(way);
    // The codes live for some minutes only.
    o.p.faults = { down: "all" };
    await turnAfter(24 * 60 - 2);
    const { it, ended } = await made(o, way);
    await turnAfter(3);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    if (ended) expect(await ended()).toEqual(way.ends);
    expect(await it.use()).toEqual(way.onHold);
    o.p.faults = {};
    await turnAfter(1.1);
    expect(companyStanding(idOf("Anna"))).toBe("open");
    expect(await it.use()).toBe("open");
  });
});

it("a refusal cancels the move with a line in the audit log", async () => {
  const [way] = WAYS["move-code"] as Way[];
  const o = await annasOffice(way);
  await way.make(o);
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

describe("at a refusal", () => {
  it.each(cases)("%s closes at once", async (_name, way) => {
    const o = await annasOffice(way);
    await turnAfter(16);
    later(14);
    const { it, ended } = await made(o, way);
    o.p.endRefreshTokensOf("anna");
    await turnAfter(2);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    if (ended) expect(await ended()).toEqual(way.ends);
    expect(await it.use()).toEqual(way.refused);
    const b = new Browser(o.srv);
    await b.signIn(o.p);
    expect(b.user()).toBe("Anna");
    expect(await it.use()).toEqual(way.after);
  });
});
