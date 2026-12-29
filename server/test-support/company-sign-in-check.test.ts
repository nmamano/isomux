// Company sign-in, the check (task ab6183d8, part 2): the office asks the
// provider about each connected member with their refresh token.
//
// What this freezes:
//   - a refusal of the token itself, and nothing else, pauses at once; no
//     answer closes after 24 hours, and the first good answer opens again;
//   - a refresh token works once, so the new one is saved before anything else
//     can fail, and the office never sends one twice;
//   - an answer that comes late changes nothing that came after it;
//   - a stop waits for the calls in flight, and a start does not ask everybody
//     at once.
//
// What a pause ends is in company-sign-in-pause.test.ts. The decisions
// themselves are searched in formal/company-sign-in. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { handleRevoke } from "../admin-socket.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import {
  companyCheckTurn,
  stopCompanyChecks,
} from "../company-sign-in/check.ts";
import { lockOfficeNow, resetOfficeLockGate } from "../office-lock-gate.ts";
import {
  Browser,
  ENTRA,
  GOOGLE,
  OKTA,
  api,
  chooseAccess,
  connectedOffice,
  fx,
  heldTokens,
  idOf,
  later,
  newProvider,
  putEnabled,
  resetCompanyFixture,
  signedIn,
  staff,
  startChecks,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import type { Faults, TokenError } from "./oidc-test-provider.ts";

const HOUR = 60;

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

function gate(): { closed: Promise<void>; open: () => void } {
  let open = () => {};
  const closed = new Promise<void>((done) => (open = done));
  return { closed, open };
}

describe("the check: the answers", () => {
  it("asks every 15 minutes, and saves the new refresh token each time", async () => {
    const { srv, p } = await connectedOffice(["Anna"]);
    const [first] = p.refreshTokensOf("anna");
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(1);
    const [second] = p.refreshTokensOf("anna");
    expect(second).not.toBe(first);
    expect(heldTokens(srv, p, "anna")).toEqual([second]);
    await turnAfter(5);
    expect(p.seen("token")).toHaveLength(1);
    await turnAfter(11);
    expect(p.seen("token")).toHaveLength(2);
    expect(p.seen("token")[1].params.get("refresh_token")).toBe(second);
  });

  // Each check is a good one, else the 24 hours end.
  it.each<[string, string, Faults]>([
    ["Okta", OKTA, {}],
    ["Okta with no ID token", OKTA, { refreshWithoutIdToken: true }],
    ["Entra", ENTRA, {}],
    [
      "Google, that keeps the refresh token",
      GOOGLE,
      { refreshKeepsToken: true },
    ],
  ])("keeps a member in for two days at %s", async (_name, issuer, faults) => {
    const { srv, p, sessions } = await connectedOffice(
      ["Anna"],
      newProvider(issuer),
    );
    p.faults = faults;
    for (let i = 0; i < 4; i++) {
      await turnAfter(13 * HOUR);
      expect(signedIn(sessions.Anna)).toBe("Anna");
    }
    expect(p.seen("token")).toHaveLength(4);
    expect(p.seen("userinfo")).toEqual([]);
    expect(heldTokens(srv, p, "anna")).toEqual(p.refreshTokensOf("anna"));
  });

  it("pauses at once for a refusal of the token, forgets the token, and a sign-in ends the pause", async () => {
    const { srv, p, sessions } = await connectedOffice(["Anna"]);
    let session = sessions.Anna;
    for (const refreshError of [
      { error: "invalid_grant" },
      { error: "interaction_required" },
      { error: "access_denied" },
      { error: "access_denied", status: 403 },
      // Entra: IT switched the app off for everyone.
      { error: "unauthorized_client", codes: [7000112] },
    ] satisfies TokenError[]) {
      p.faults = { refreshError };
      await turnAfter(16);
      expect([refreshError, signedIn(session)]).toEqual([refreshError, null]);
      // The provider would still take it: it is the office that lets it go.
      expect(p.refreshTokensOf("anna")).toHaveLength(1);
      expect(heldTokens(srv, p, "anna")).toEqual([]);
      const asked = p.seen("token").length;
      await turnAfter(16);
      expect(p.seen("token")).toHaveLength(asked);

      p.faults = {};
      p.endRefreshTokensOf("anna");
      const b = new Browser(srv);
      await b.signIn(p);
      expect(b.user()).toBe("Anna");
      expect(signedIn(session)).toBeNull();
      session = b.session;
      expect(signedIn(session)).toBe("Anna");
    }
  });

  it("asks Google for a new refresh token at the sign-in after a refusal", async () => {
    const { srv, p } = await connectedOffice(["Anna"], newProvider(GOOGLE));
    p.endRefreshTokensOf("anna");
    await turnAfter(16);
    // Kept, the dead token would end the new session at the next check.
    p.faults = { refreshTokenOnlyWithConsent: true, refreshKeepsToken: true };
    const b = new Browser(srv);
    const res = await b.signIn(p);
    await b.get(b.back(p, res.headers.get("location")));
    expect(b.user()).toBe("Anna");
    await turnAfter(16);
    expect(b.user()).toBe("Anna");
  });

  it("pauses nobody for any other answer, and asks again with the token that still works", async () => {
    const { srv, p, sessions } = await connectedOffice(["Anna"]);
    for (const faults of [
      { down: "all" },
      { down: "token" },
      { refreshError: { error: "invalid_client", status: 401 } },
      {
        refreshError: {
          error: "invalid_client",
          status: 401,
          codes: [7000215],
        },
      },
      { refreshError: { error: "unauthorized_client", status: 401 } },
      { refreshError: { error: "unauthorized_client" } },
      { refreshError: { error: "unauthorized_client", codes: [700016] } },
      { refreshError: { error: "invalid_request" } },
      { refreshError: { error: "temporarily_unavailable", status: 503 } },
      { refreshError: { error: "slow_down", status: 429 } },
      { refreshError: { error: "", status: 429, text: "Too many requests" } },
      { refreshError: { error: "", status: 502, text: "<h1>Bad gateway" } },
    ] satisfies Faults[]) {
      p.faults = faults;
      const before = heldTokens(srv, p, "anna");
      expect(before).toHaveLength(1);
      await turnAfter(16);
      expect([faults, signedIn(sessions.Anna)]).toEqual([faults, "Anna"]);
      p.faults = {};
      expect([faults, heldTokens(srv, p, "anna")]).toEqual([faults, before]);
      await turnAfter(16);
      expect(heldTokens(srv, p, "anna")).toEqual(p.refreshTokensOf("anna"));
      expect(heldTokens(srv, p, "anna")).not.toEqual(before);
    }
  });

  // The provider took the refresh token, and the answer then fails a check of
  // the office. The old token is spent: sent again, it would be a refusal.
  it.each<[string, Faults]>([
    ["the keys cannot be read", { down: "keys" }],
    ["the key is not in the list", { signature: "unknown-key" }],
    ["the clocks do not agree", { idToken: { exp: 1 } }],
  ])("keeps the new refresh token when %s", async (_name, faults) => {
    const { srv, p, sessions } = await connectedOffice(["Anna"]);
    const [first] = p.refreshTokensOf("anna");
    p.faults = faults;
    await turnAfter(16);
    const [second] = p.refreshTokensOf("anna");
    expect(second).not.toBe(first);
    expect(heldTokens(srv, p, "anna")).toEqual([second]);
    p.faults = {};
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(2);
    expect(signedIn(sessions.Anna)).toBe("Anna");
  });

  it.each<[string, Faults]>([
    [OKTA, { refreshSub: "bo" }],
    [ENTRA, { idToken: { oid: "oid-bo" } }],
  ])(
    "takes nothing from an answer of %s that names another account",
    async (issuer, faults) => {
      const { srv, p, sessions } = await connectedOffice(
        ["Anna"],
        newProvider(issuer),
      );
      p.faults = faults;
      await turnAfter(16);
      expect(p.seen("token")).toHaveLength(1);
      expect(signedIn(sessions.Anna)).toBe("Anna");
      for (const sub of ["anna", "bo"])
        expect(heldTokens(srv, p, sub)).toEqual([]);
      // It counts for nothing: the day goes on from the Connect.
      later(24 * HOUR - 16);
      expect(signedIn(sessions.Anna)).toBeNull();
    },
  );

  it("holds a member after 24 hours without a good answer, asks each minute, and opens the same session again", async () => {
    const { srv, p, sessions } = await connectedOffice(["Anna"]);
    await turnAfter(16);
    p.faults = { down: "token" };
    await turnAfter(23 * HOUR);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    // By the clock alone, with no turn between.
    later(HOUR);
    const open = () => api(srv, "/api/users", { session: sessions.Anna });
    expect(signedIn(sessions.Anna)).toBeNull();
    expect((await open()).status).toBe(401);
    await companyCheckTurn();
    const asked = p.seen("token").length;
    await turnAfter(0.5);
    expect(p.seen("token")).toHaveLength(asked);
    await turnAfter(1);
    expect(p.seen("token")).toHaveLength(asked + 1);
    p.faults = {};
    expect(signedIn(sessions.Anna)).toBeNull();
    await turnAfter(1.5);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    expect((await open()).status).not.toBe(401);
  });

  // A machine can start with a wrong clock and correct it later.
  it("goes on with its checks when the clock goes back", async () => {
    const { p, sessions } = await connectedOffice(["Anna"]);
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(1);
    later(-10 * HOUR);
    p.endRefreshTokensOf("anna");
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(2);
    expect(signedIn(sessions.Anna)).toBeNull();
  });

  it("asks nothing while the feature is hidden, off or without its secret", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Anna"]);
    const asks = async () => {
      const before = p.requests.length;
      await turnAfter(16);
      return p.requests.length > before;
    };
    _testSetCompanySignInReady(false);
    expect(await asks()).toBe(false);
    _testSetCompanySignInReady(true);
    expect(await asks()).toBe(true);
    await putEnabled(srv, owner, false);
    expect(await asks()).toBe(false);
    // Nobody can check now, and nobody is kept out for it.
    later(30 * HOUR);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    // The switch starts the turn itself: a member on hold waits for no timer.
    const before = p.requests.length;
    await putEnabled(srv, owner, true);
    await until(() => signedIn(sessions.Anna) === "Anna");
    expect(p.requests.length).toBeGreaterThan(before);
    rmSync(join(srv.stateRoot, "company-sign-in/client-secret"));
    fx.server = await srv.restart();
    expect(await asks()).toBe(false);
    expect(signedIn(sessions.Anna)).toBe("Anna");
  });
});

describe("the check: the groups", () => {
  it("asks the userinfo only for groups that the ID token lacks", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Anna"]);
    const calls = async (faults: Faults) => {
      p.faults = faults;
      p.requests.length = 0;
      await turnAfter(16);
      expect(p.seen("token")).toHaveLength(1);
      expect(signedIn(sessions.Anna)).toBe("Anna");
      return p.seen("userinfo").length;
    };
    const lacking = { idToken: { groups: undefined } };
    expect(await calls(lacking)).toBe(0);
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    expect(await calls({})).toBe(0);
    expect(await calls(lacking)).toBe(1);
    await chooseAccess(srv, owner, {
      allowedGroups: null,
      ownersGroup: "staff",
    });
    expect(await calls(lacking)).toBe(1);
  });

  it("has the new refresh token on disk before the userinfo answers, and loses nobody when it does not", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Anna"]);
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    const userinfo = gate();
    p.faults = { idToken: { groups: undefined }, down: undefined };
    p.hold = { userinfo: userinfo.closed };
    const turn = turnAfter(16);
    await until(() => p.requestsHeld.userinfo === 1);
    expect(p.refreshTokensOf("anna")).toHaveLength(1);
    expect(heldTokens(srv, p, "anna")).toEqual(p.refreshTokensOf("anna"));
    userinfo.open();
    await turn;
    p.faults.down = "userinfo";
    await turnAfter(16);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    // The token before it would be a refusal.
    p.faults.down = undefined;
    await turnAfter(16);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    expect(p.seen("token")).toHaveLength(3);
  });

  it("pauses a member who left the groups, and keeps the new refresh token", async () => {
    const { srv, owner, p, sessions, people } = await connectedOffice(["Anna"]);
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    people.Anna.claims!.groups = ["guests"];
    await turnAfter(16);
    expect(signedIn(sessions.Anna)).toBeNull();
    expect(p.refreshTokensOf("anna")).toHaveLength(1);
    expect(heldTokens(srv, p, "anna")).toEqual(p.refreshTokensOf("anna"));
    // Only a sign-in ends it.
    people.Anna.claims!.groups = ["staff"];
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(1);
    const b = new Browser(srv);
    await b.signIn(p);
    expect(b.user()).toBe("Anna");
    expect(signedIn(sessions.Anna)).toBeNull();
  });
});

// The provider answered with the groups there, as it does to a check.
it("pauses a member whose own sign-in shows that they left the groups", async () => {
  const { srv, owner, p, sessions, people } = await connectedOffice(["Anna"]);
  await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
  people.Anna.claims!.groups = ["guests"];
  const signIn = async () => {
    const b = new Browser(srv);
    return [(await b.signIn(p)).status, b.user()];
  };
  expect(await signIn()).toEqual([403, null]);
  expect(companyStanding(idOf("Anna"))).toBe("refused");
  // The provider did not refuse the token.
  expect(heldTokens(srv, p, "anna")).toHaveLength(1);
  expect(await signIn()).toEqual([403, null]);
  people.Anna.claims!.groups = ["staff"];
  expect(await signIn()).toEqual([303, "Anna"]);
  expect(signedIn(sessions.Anna)).toBeNull();
});

describe("the check: what comes between", () => {
  type Setup = Awaited<ReturnType<typeof connectedOffice>>;
  const remove = async ({ srv, owner }: Setup, path: string) => {
    const r = await api(srv, path, {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(r.status).toBeLessThan(300);
  };
  const signIn = async ({ srv, p }: Setup) => {
    const b = new Browser(srv);
    await b.signIn(p);
    return b;
  };
  it.each<[string, "good" | "refused", (s: Setup) => Promise<unknown>]>([
    ["a sign-in", "refused", signIn],
    ["a sign-in", "good", signIn],
    [
      "a disconnect",
      "good",
      (s) => remove(s, "/api/users/Anna/company-account"),
    ],
    [
      "an admin revoke",
      "good",
      () => handleRevoke({ name: "Anna" }, undefined),
    ],
    ["a removal", "good", (s) => remove(s, "/api/users/Anna")],
  ])(
    "lets %s win over a %s answer that comes late",
    async (_w, answer, act) => {
      const s = await connectedOffice(["Anna"]);
      const { srv, p, sessions } = s;
      const token = gate();
      p.holdToken = token.closed;
      const turn = turnAfter(16);
      await until(() => p.tokenRequestsHeld === 1);
      p.holdToken = null;
      const known = p.refreshTokensOf("anna");
      const b = await act(s);
      // The one that a sign-in brought.
      const wanted = p
        .refreshTokensOf("anna")
        .filter((t) => !known.includes(t));
      if (answer === "refused")
        p.faults = { refreshError: { error: "invalid_grant" } };
      token.open();
      await turn;
      expect(p.seen("token").length).toBeGreaterThan(0);
      expect(heldTokens(srv, p, "anna")).toEqual(wanted);
      if (!(b instanceof Browser)) return;
      expect([b.user(), signedIn(sessions.Anna)]).toEqual(["Anna", "Anna"]);
      p.faults = {};
      await turnAfter(16);
      expect(b.user()).toBe("Anna");
    },
  );

  it("goes by the group rules of the moment when the answer comes", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Anna"]);
    const token = gate();
    p.holdToken = token.closed;
    const turn = turnAfter(16);
    await until(() => p.tokenRequestsHeld === 1);
    await chooseAccess(srv, owner, { allowedGroups: ["another group"] });
    token.open();
    await turn;
    expect(signedIn(sessions.Anna)).toBeNull();
  });

  it("has one call for a member and ten for the office at a time", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `M${i}`);
    const { p, sessions } = await connectedOffice(names);
    const token = gate();
    p.holdToken = token.closed;
    const turns = [turnAfter(16)];
    await until(() => p.tokenRequestsHeld === 10);
    turns.push(turnAfter(16));
    await Bun.sleep(50);
    expect(p.seen("token")).toHaveLength(10);
    token.open();
    await Promise.all(turns);
    p.holdToken = null;
    await companyCheckTurn();
    const asked = p.seen("token").map((r) => r.params.get("refresh_token"));
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.length).toBeGreaterThanOrEqual(12);
    for (const name of names) expect(signedIn(sessions[name])).toBe(name);
  }, 20_000);

  it("goes on with a new refresh token that it could not save, and saves it later", async () => {
    const { srv, p, sessions } = await connectedOffice(["Anna"]);
    const inTheWay = join(
      srv.stateRoot,
      "company-sign-in/refresh-tokens.json.tmp",
    );
    mkdirSync(inTheWay);
    await turnAfter(16);
    expect(heldTokens(srv, p, "anna")).toEqual([]);
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(2);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    rmdirSync(inTheWay);
    await turnAfter(1);
    expect(p.seen("token")).toHaveLength(2);
    expect(p.refreshTokensOf("anna")).toHaveLength(1);
    expect(heldTokens(srv, p, "anna")).toEqual(p.refreshTokensOf("anna"));
  });
});

describe("the check: the stop and the start", () => {
  it("stops only when the new refresh token is on disk, and asks nothing more", async () => {
    const { srv, owner, p } = await connectedOffice(["Anna", "Bo"]);
    await chooseAccess(srv, owner, { allowedGroups: ["staff"] });
    p.faults = { idToken: { groups: undefined } };
    const token = gate();
    p.holdToken = token.closed;
    const turn = turnAfter(16);
    await until(() => p.tokenRequestsHeld === 2);
    let stopped = false;
    const stop = stopCompanyChecks().then(() => (stopped = true));
    await Bun.sleep(30);
    expect(stopped).toBe(false);
    token.open();
    await stop;
    for (const sub of ["anna", "bo"]) {
      expect(p.refreshTokensOf(sub)).toHaveLength(1);
      expect(heldTokens(srv, p, sub)).toEqual(p.refreshTokensOf(sub));
    }
    await turn;
    await turnAfter(16);
    expect(p.seen("token")).toHaveLength(2);
    expect(p.seen("userinfo")).toEqual([]);
  });

  // The provider's document is read again each hour, and that can take 10 s.
  // A locked office has moved, and the new one has the same tokens.
  it.each<[string, () => unknown]>([
    ["the stop", stopCompanyChecks],
    ["the lock of the office", lockOfficeNow],
  ])(
    "sends no refresh token after %s, also in a check that began before it",
    async (_what, act) => {
      const { p } = await connectedOffice(["Anna"]);
      const document = gate();
      p.hold = { discovery: document.closed };
      const turn = turnAfter(2 * HOUR);
      await until(() => p.requestsHeld.discovery === 1);
      const done = act();
      document.open();
      await Promise.all([done, turn]);
      await turnAfter(16);
      resetOfficeLockGate();
      expect(p.seen("token")).toEqual([]);
    },
  );

  it("asks at a start first about the members on hold", async () => {
    const { srv, p, sessions } = await connectedOffice(["Bo", "Anna", "Cleo"]);
    later(25 * HOUR);
    for (const name of ["bo", "cleo"]) {
      p.person = staff(name);
      const b = new Browser(srv);
      await b.signIn(p);
      expect(b.user()).not.toBeNull();
    }
    const [anna] = p.refreshTokensOf("anna");
    p.requests.length = 0;
    fx.server = await srv.restart({
      // Last in the file, so that no order of the records puts them first.
      beforeBoot: () => {
        const file = join(srv.stateRoot, "company-sign-in/links.json");
        const records = JSON.parse(readFileSync(file, "utf8")) as {
          members: Record<string, unknown>;
        };
        const { [idOf("Anna")]: last, ...rest } = records.members;
        records.members = { ...rest, [idOf("Anna")]: last };
        writeFileSync(file, JSON.stringify(records));
      },
    });
    expect(signedIn(sessions.Anna)).toBeNull();
    startChecks();
    await until(() => signedIn(sessions.Anna) === "Anna");
    expect(p.seen("token")[0].params.get("refresh_token")).toBe(anna);
  });

  it("spreads the others over the 15 minutes after a start", async () => {
    const names = ["Anna", "Bo", "Cleo", "Dana"];
    const { srv, p, sessions } = await connectedOffice(names);
    await turnAfter(16);
    const tokens = names.map(
      (name) => p.refreshTokensOf(name.toLowerCase())[0],
    );
    fx.server = await srv.restart();
    p.requests.length = 0;
    startChecks();
    await companyCheckTurn();
    const perTurn = [p.seen("token").length];
    for (let i = 0; i < 15; i++) {
      const before = p.seen("token").length;
      await turnAfter(1);
      perTurn.push(p.seen("token").length - before);
    }
    expect(Math.max(...perTurn)).toBeLessThan(names.length);
    const asked = p.seen("token").map((r) => r.params.get("refresh_token"));
    expect(asked).toEqual(expect.arrayContaining(tokens));
    for (const name of names) expect(signedIn(sessions[name])).toBe(name);
  });

  it("asks about everybody also when each start is 10 minutes after the last", async () => {
    const names = ["Anna", "Bo", "Cleo", "Dana"];
    const { p } = await connectedOffice(names);
    await turnAfter(16);
    const tokens = names.map(
      (name) => p.refreshTokensOf(name.toLowerCase())[0],
    );
    p.requests.length = 0;
    for (let i = 0; i < 3; i++) {
      startChecks();
      for (let j = 0; j < 5; j++) await turnAfter(2);
    }
    const asked = p.seen("token").map((r) => r.params.get("refresh_token"));
    expect(asked).toEqual(expect.arrayContaining(tokens));
  });
});
