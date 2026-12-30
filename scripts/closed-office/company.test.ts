import { expect, test } from "bun:test";
import fixture from "../../server/test-support/keycloak-realm.json";
import { companyRealm } from "./company.ts";

const input = {
  redirectUri: "https://office.closed.test/auth/company/callback",
  clientSecret: "secret-1f",
  group: "group-2e",
  person: {
    username: "person-3d",
    password: "password-4c",
    email: "email-5b@example.com",
    firstName: "First",
    lastName: "Last",
  },
};

test("the realm holds one person, in the one group, and one client that names the groups", () => {
  const realm = companyRealm(input);
  const { username, password, email, firstName, lastName } = input.person;
  expect(realm.groups).toEqual([{ name: input.group }]);
  expect(realm.users).toHaveLength(1);
  expect(realm.users![0]).toMatchObject({
    username,
    email,
    firstName,
    lastName,
    enabled: true,
    emailVerified: true,
    groups: [`/${input.group}`],
    // It gives offline access, without which the office gets no refresh token.
    realmRoles: [`default-roles-${realm.realm}`],
    credentials: [{ type: "password", value: password, temporary: false }],
  });
  const names = fixture.clients.find((c) => c.clientId === "office-names")!;
  expect(realm.clients).toEqual([
    {
      ...names,
      secret: input.clientSecret,
      redirectUris: [input.redirectUri],
    },
  ]);
});

test("nothing that a tester can read in the code signs in at the provider", () => {
  const known = [
    ...fixture.users.flatMap((u) => [
      u.username,
      u.email,
      ...u.credentials.map((c) => c.value),
    ]),
    ...fixture.clients.flatMap((c) => [c.secret, ...c.redirectUris]),
  ];
  const text = JSON.stringify(companyRealm(input));
  expect(text).toContain(input.person.password);
  expect(known.filter((k) => text.includes(k))).toEqual([]);
});
