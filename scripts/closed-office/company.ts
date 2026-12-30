// Company sign-in in the closed test office (README.md in this folder): a real
// Keycloak in a container of its own, with one person. The seed opens the door,
// and that person's first sign-in makes them a member.
import { randomBytes } from "node:crypto";
import fixture from "../../server/test-support/keycloak-realm.json";
import { signInAtKeycloak } from "../../server/test-support/keycloak-fixture.ts";
import type {
  CompanyAccountRes,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import {
  asCookie,
  cookiesOf,
  type Office,
  ORIGIN,
  PROVIDER,
  run,
  sessionOf,
  until,
} from "./docker.ts";

const ISSUER = `${PROVIDER}/realms/${fixture.realm}`;
const CLIENT = "office-names";
/** Keycloak took 75 s on a busy machine. */
const READY_SECONDS = 300;

/** The one person at the provider. */
export interface Person {
  username: string;
  password: string;
  email: string;
  firstName: string;
  lastName: string;
}

/**
 * The realm for Keycloak's admin API: the settings of the test realm, with
 * nothing of its people and its secrets, which a tester can read in the code.
 */
export function companyRealm({
  redirectUri,
  clientSecret,
  group,
  person: { password, ...person },
}: {
  /** Of the office under test: /auth/company/callback. */
  redirectUri: string;
  clientSecret: string;
  /** The name of the one group. The person is in it. */
  group: string;
  person: Person;
}) {
  const client = fixture.clients.find((c) => c.clientId === CLIENT);
  if (!client) throw new Error(`the test realm has no client ${CLIENT}`);
  return {
    ...fixture,
    groups: [{ name: group }],
    users: [
      {
        ...person,
        enabled: true,
        emailVerified: true,
        groups: [`/${group}`],
        realmRoles: [`default-roles-${fixture.realm}`],
        credentials: [{ type: "password", value: password, temporary: false }],
      },
    ],
    clients: [{ ...client, secret: clientSecret, redirectUris: [redirectUri] }],
  };
}

/** Whether the provider answers in the office's container, with the right certificate. */
export async function providerAnswers(
  office: Office,
  issuer = ISSUER,
): Promise<boolean> {
  const { status } = await office.send({
    method: "GET",
    path: `${issuer}/.well-known/openid-configuration`,
  });
  return status === 200;
}

/** Waits for Keycloak and gives it the realm. */
async function makeRealm(
  office: Office,
  container: string,
  realm: ReturnType<typeof companyRealm>,
): Promise<void> {
  const inspect = (format: string) =>
    run("docker", ["inspect", "--format", format, container]);
  await until(
    "Keycloak",
    async () => {
      if (await providerAnswers(office, `${PROVIDER}/realms/master`))
        return true;
      if (inspect("{{.State.Running}}").trim() !== "true")
        throw new Error(
          `Keycloak stopped:\n${run("docker", ["logs", "--tail", "60", container])}`,
        );
      return null;
    },
    READY_SECONDS,
  );
  const password = inspect("{{range .Config.Env}}{{println .}}{{end}}")
    .split("\n")
    .find((line) => line.startsWith("KC_BOOTSTRAP_ADMIN_PASSWORD="))
    ?.slice("KC_BOOTSTRAP_ADMIN_PASSWORD=".length);
  if (!password) throw new Error("Keycloak has no admin password");
  const token = await office.send({
    method: "POST",
    path: `${PROVIDER}/realms/master/protocol/openid-connect/token`,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "admin-cli",
      username: "admin",
      password,
    }).toString(),
  });
  if (token.status !== 200)
    throw new Error(`Keycloak's admin sign-in: ${token.status}`);
  const made = await office.send({
    method: "POST",
    path: `${PROVIDER}/admin/realms`,
    headers: {
      Authorization: `Bearer ${JSON.parse(token.text).access_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(realm),
  });
  if (made.status !== 201)
    throw new Error(`Keycloak's new realm: ${made.status} ${made.text}`);
}

/**
 * Opens company sign-in, and signs the person in as a stranger does it, from
 * the wall. `rooms` are the rooms of each member whom a first sign-in makes:
 * who becomes one through this door reads their canaries.
 */
export async function openCompany(
  office: Office,
  container: string,
  owner: Record<string, string>,
  input: { group: string; email: string; rooms: string[] },
): Promise<{ id: string; path: string }> {
  const random = () => randomBytes(24).toString("hex");
  const { group, email, rooms } = input;
  const person: Person = {
    username: "dana",
    password: random(),
    email,
    firstName: "Dana",
    lastName: "Company",
  };
  const clientSecret = random();
  const settings = "/api/company-sign-in";
  const redirectUri = `${ORIGIN}/auth/company/callback`;
  await makeRealm(
    office,
    container,
    companyRealm({ redirectUri, clientSecret, group, person }),
  );

  // Its cookies stay at Keycloak, and the office's at the office.
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    const res = await office.send({
      method: init.method ?? "GET",
      path: url,
      headers: init.headers as Record<string, string>,
      body: init.body as string | undefined,
    });
    if (res.status === 0) throw new Error(`Keycloak: ${res.text}`);
    const headers = new Headers(res.cookies.map((c) => ["Set-Cookie", c]));
    if (res.location) headers.set("Location", res.location);
    return new Response(res.text, { status: res.status, headers });
  };
  // The browser goes to the provider and comes back with its pending cookie.
  const comesBack = async (address: string | null, cookie: string) => {
    const path = await signInAtKeycloak(address, person.username, {
      issuer: ISSUER,
      password: person.password,
      send,
    });
    return office.send({ method: "GET", path, headers: { Cookie: cookie } });
  };

  await office.must(owner, "PUT", settings, {
    issuer: ISSUER,
    clientId: CLIENT,
    clientSecret,
  });
  const started = await office.send({
    method: "POST",
    path: `${settings}/test`,
    headers: owner,
  });
  if (started.status !== 200)
    throw new Error(`the test of the provider: ${started.status}`);
  await comesBack(
    JSON.parse(started.text).url,
    `${owner.Cookie}; ${cookiesOf(started)}`,
  );
  const { test, access }: CompanySignInWire = await office.must(
    owner,
    "GET",
    settings,
  );
  if (!test?.ok)
    throw new Error(`the test of the provider: ${JSON.stringify(test)}`);
  await office.must(owner, "PUT", `${settings}/access`, {
    version: access.version,
    allowedGroups: [group],
    ownersGroup: null,
    autoMembers: true,
    newMembers: { rooms, pack: null },
  });
  await office.must(owner, "PUT", `${settings}/enabled`, { enabled: true });

  const wall = await office.send({ method: "GET", path: "/auth/company" });
  const back = await comesBack(wall.location, cookiesOf(wall));
  const cookie = asCookie(sessionOf("/auth/company/callback", back));
  const member = `/api/users/${person.firstName}%20${person.lastName}`;
  const { user } = await office.must(cookie, "GET", member);
  // Only a member themselves and an owner may read this.
  const path = `${member}/company-account`;
  const account: CompanyAccountRes = await office.must(cookie, "GET", path);
  if (user.role !== "member" || !account.connected || account.email !== email)
    throw new Error("the company sign-in did not make the person a member");
  return { id: user.id, path };
}
