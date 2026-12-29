// Company sign-in against a real Keycloak (task ab6183d8): code that we did not
// write, over https with a company's own certificate authority. The rules are in
// server/test-support/company-sign-in*.test.ts, against a provider of ours; here
// stands what only a real one can say: its sign-in, its refusals, how it names
// groups, and that each refresh token works once.
//
//   scripts/keycloak-rig.sh start <empty dir>
//   ISOMUX_TEST_KEYCLOAK=1 NODE_EXTRA_CA_CERTS=<dir>/ca.pem \
//     bun test server/company-sign-in/keycloak.live.test.ts
//
// A case moves the clock only forward: a member who was checked "later" is not
// due at an earlier time, and a removed one would look open.

import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
  setSystemTime,
} from "bun:test";
import type { CompanySignInWire } from "../../shared/contract-shapes.ts";
import {
  Browser,
  chooseAccess,
  code,
  idOf,
  putEnabled,
  putSettings,
  resetCompanyFixture,
  settings,
  shownOffice,
  signedIn,
  startChecks,
  turnAfter,
} from "../test-support/company-sign-in-fixture.ts";
import {
  endBrowserSessions,
  endKeycloakSessions,
  KEYCLOAK_ISSUER,
  KEYCLOAK_SECRET,
  NAMES_CLIENT,
  PATHS_CLIENT,
  setInGroup,
  setKeycloakUserOn,
  signInAtKeycloak,
} from "../test-support/keycloak-fixture.ts";
import type { SeededIdentity, TestServer } from "../test-support/harness.ts";
import { companyStanding } from "./accounts.ts";

setDefaultTimeout(60_000);
const enabled = process.env.ISOMUX_TEST_KEYCLOAK === "1";

type Office = { srv: TestServer; owner: SeededIdentity };

// Saves the provider and runs the owner's test there. Answers what it found.
async function tested(
  { srv, owner }: Office,
  clientId: string,
  clientSecret = KEYCLOAK_SECRET,
): Promise<CompanySignInWire["test"]> {
  const put = await putSettings(srv, owner, {
    issuer: KEYCLOAK_ISSUER,
    clientId,
    clientSecret,
  });
  expect(put.status).toBe(200);
  const b = new Browser(srv, owner.rawSessionId);
  const res = await b.post("/api/company-sign-in/test");
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  await b.get(await signInAtKeycloak(url, "morgan"));
  return (await settings(srv, owner)).test;
}

// Live, for the people of `group`: the first sign-in makes the member.
async function liveFor(group: string, clientId: string): Promise<Office> {
  const office = await shownOffice();
  expect(await tested(office, clientId)).toMatchObject({
    ok: true,
    groups: [group],
  });
  await chooseAccess(office.srv, office.owner, {
    allowedGroups: [group],
    ownersGroup: null,
    autoMembers: true,
  });
  const on = await putEnabled(office.srv, office.owner, true);
  expect([on.status, code(on)]).toEqual([200, undefined]);
  startChecks();
  return office;
}

// The whole way in from the wall. Answers the session, or null when the office
// gives none. Throws when Keycloak itself lets nobody in.
async function comesIn(
  { srv }: Office,
  user: string,
): Promise<string | undefined> {
  const b = new Browser(srv);
  const { headers } = await b.get("/auth/company?next=%2F");
  await b.get(await signInAtKeycloak(headers.get("location"), user));
  return b.user() === null ? undefined : [...b.cookies.values()][0];
}
const standing = (name: string) => companyStanding(idOf(name));

describe.skipIf(!enabled)("a real Keycloak", () => {
  beforeAll(() => {
    if (!process.env.NODE_EXTRA_CA_CERTS)
      throw new Error("NODE_EXTRA_CA_CERTS names the rig's ca.pem");
  });
  afterEach(async () => {
    setSystemTime();
    await resetCompanyFixture();
    for (const user of ["anna", "bea"]) {
      await setKeycloakUserOn(user, true);
      await setInGroup(user, "staff", true);
    }
  });

  it("lets a person of the group in, not another one, and each check spends one refresh token and keeps the next", async () => {
    const office = await liveFor("staff", NAMES_CLIENT);
    const anna = await comesIn(office, "anna");
    expect(signedIn(anna!)).toBe("Anna Test");
    expect(await comesIn(office, "cleo")).toBeUndefined();
    // The realm revokes a token at its use: a spent one, sent again, is a
    // refusal.
    for (let i = 0; i < 3; i++) {
      await turnAfter(16);
      expect([i, standing("Anna Test"), signedIn(anna!)]).toEqual([
        i,
        "open",
        "Anna Test",
      ]);
    }
    expect((await settings(office.srv, office.owner)).failing).toBeNull();
    // The office asks for offline access: without it, its token ends with the
    // person's session in the browser.
    await endBrowserSessions("anna");
    await turnAfter(16);
    expect(signedIn(anna!)).toBe("Anna Test");
  });

  it("knows a group by its path when the client sends paths", async () => {
    const office = await liveFor("/staff", PATHS_CLIENT);
    const anna = await comesIn(office, "anna");
    await turnAfter(16);
    expect(signedIn(anna!)).toBe("Anna Test");
    await setInGroup("anna", "staff", false);
    await turnAfter(16);
    expect(signedIn(anna!)).toBeNull();
  });

  it("ends the access of a person who leaves the group, until they are back in it and sign in", async () => {
    const office = await liveFor("staff", NAMES_CLIENT);
    const anna = await comesIn(office, "anna");
    const bea = await comesIn(office, "bea");
    await setInGroup("anna", "staff", false);
    await turnAfter(16);
    expect([standing("Anna Test"), signedIn(anna!)]).toEqual(["refused", null]);
    expect([standing("Bea Test"), signedIn(bea!)]).toEqual([
      "open",
      "Bea Test",
    ]);
    expect(await comesIn(office, "anna")).toBeUndefined();

    await setInGroup("anna", "staff", true);
    const again = await comesIn(office, "anna");
    expect(signedIn(again!)).toBe("Anna Test");
    await turnAfter(16);
    expect(standing("Anna Test")).toBe("open");
  });

  it("ends the access of a person whom IT disables or signs out everywhere", async () => {
    const office = await liveFor("staff", NAMES_CLIENT);
    const anna = await comesIn(office, "anna");
    const bea = await comesIn(office, "bea");
    await endKeycloakSessions("anna");
    await setKeycloakUserOn("bea", false);
    await turnAfter(16);
    expect([signedIn(anna!), signedIn(bea!)]).toEqual([null, null]);
    expect([standing("Anna Test"), standing("Bea Test")]).toEqual([
      "refused",
      "refused",
    ]);
    // Anna only signs in again. Bea has no way back from Keycloak.
    expect(signedIn((await comesIn(office, "anna"))!)).toBe("Anna Test");
    const way = await comesIn(office, "bea").then(
      () => "back at the office",
      (e: Error) => e.message,
    );
    expect(way).toStartWith("Keycloak lets nobody in");
  });

  it("says that the client secret is wrong", async () => {
    expect(
      await tested(await shownOffice(), NAMES_CLIENT, "another-secret"),
    ).toMatchObject({ ok: false, reason: "bad_client" });
  });

  // Bun reads the variable at its start, so each answer is a process of its own.
  it.each([
    [true, "https"],
    [false, "unreachable"],
  ])(
    "trusts the company's certificate authority only through NODE_EXTRA_CA_CERTS: %j",
    async (named, wanted) => {
      const { NODE_EXTRA_CA_CERTS: ca, ...env } = process.env;
      const ask = `
        const { authorizationUrl } = await import(${JSON.stringify(
          new URL("./provider.ts", import.meta.url).pathname,
        )});
        const res = await authorizationUrl(
          { issuer: ${JSON.stringify(KEYCLOAK_ISSUER)}, clientId: "c", clientSecret: "s", domain: null, groupsClaim: "groups" },
          { state: "s", nonce: "n", codeVerifier: "v".repeat(43), redirectUri: "https://office.example.test/", consent: false },
        );
        console.log(res.ok ? new URL(res.url).protocol.slice(0, -1) : res.reason);`;
      const child = Bun.spawn([process.execPath, "-e", ask], {
        env: { ...env, ...(named ? { NODE_EXTRA_CA_CERTS: ca } : {}) },
        stderr: "pipe",
      });
      expect((await new Response(child.stdout).text()).trim()).toBe(wanted);
    },
  );
});
