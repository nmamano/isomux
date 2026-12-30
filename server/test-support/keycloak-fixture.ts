// A real Keycloak for keycloak.live.test.ts (scripts/keycloak-rig.sh starts it):
// the way of a person through its sign-in page, and what an admin does there.
// The realm is keycloak-realm.json: morgan, anna and bea are in the group staff,
// cleo in none.

const BASE = "https://localhost:18443";
export const KEYCLOAK_ISSUER = `${BASE}/realms/acme`;
export const KEYCLOAK_SECRET = "office-client-secret";
// The client that names the groups ("staff"), and the one that sends their paths
// ("/staff").
export const NAMES_CLIENT = "office-names";
export const PATHS_CLIENT = "office-paths";

const FORM = { "Content-Type": "application/x-www-form-urlencoded" };
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 300);

// Opens an address of the office at Keycloak as a browser with no session there,
// types the name and the password, and returns the path of the office that
// Keycloak sends the browser back to. Throws with Keycloak's words when it does
// not (a disabled person gets no way back). The closed test office
// (scripts/closed-office) has another issuer, and sends from a container.
export async function signInAtKeycloak(
  address: string | null,
  user: string,
  {
    issuer = KEYCLOAK_ISSUER,
    password = `${user}-password`,
    send = fetch,
  }: {
    issuer?: string;
    password?: string;
    send?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
): Promise<string> {
  if (!address?.startsWith(`${issuer}/`))
    throw new Error(`no address at Keycloak: ${address}`);
  const cookies = new Map<string, string>();
  const go = async (url: string, init: RequestInit = {}) => {
    const cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await send(url, {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers as Record<string, string>), cookie },
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair.indexOf("=");
      cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  };
  const page = await (await go(address)).text();
  const action = page.match(/action="([^"]+)"/)?.[1];
  if (!action) throw new Error(`Keycloak has no form: ${plain(page)}`);
  const res = await go(action.replaceAll("&amp;", "&"), {
    method: "POST",
    headers: FORM,
    body: new URLSearchParams({
      username: user,
      password,
    }).toString(),
  });
  const back = res.headers.get("location");
  if (!back)
    throw new Error(`Keycloak lets nobody in: ${plain(await res.text())}`);
  const url = new URL(back);
  return url.pathname + url.search;
}

// ---- What an admin does ----

let adminToken: { value: string; until: number } | null = null;
async function admin(
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  // The clock of the test can be far ahead.
  if (!adminToken || adminToken.until < performance.now()) {
    const res = await fetch(
      `${BASE}/realms/master/protocol/openid-connect/token`,
      {
        method: "POST",
        headers: FORM,
        body: "grant_type=password&client_id=admin-cli&username=admin&password=admin-password",
      },
    );
    const { access_token: value } = (await res.json()) as {
      access_token: string;
    };
    adminToken = { value, until: performance.now() + 30_000 };
  }
  const res = await fetch(`${BASE}/admin/realms/acme${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${adminToken.value}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
async function idIn(path: string): Promise<string> {
  const [first] = (await admin("GET", path)) as { id: string }[];
  if (!first) throw new Error(`not at Keycloak: ${path}`);
  return first.id;
}
const userId = (user: string) =>
  idIn(`/users?username=${encodeURIComponent(user)}&exact=true`);

export async function setInGroup(
  user: string,
  group: string,
  member: boolean,
): Promise<void> {
  const groupId = await idIn(
    `/groups?search=${encodeURIComponent(group)}&exact=true`,
  );
  await admin(
    member ? "PUT" : "DELETE",
    `/users/${await userId(user)}/groups/${groupId}`,
  );
}
export async function setKeycloakUserOn(
  user: string,
  enabled: boolean,
): Promise<void> {
  const path = `/users/${await userId(user)}`;
  // A field that is not sent is emptied.
  const now = (await admin("GET", path)) as Record<string, unknown>;
  await admin("PUT", path, { ...now, enabled });
}
// "Sign out all sessions" on the page of a user.
export async function endKeycloakSessions(user: string): Promise<void> {
  await admin("POST", `/users/${await userId(user)}/logout`);
}
// The end of the sessions of their browsers, as by their own sign-out or after
// the idle time. Keycloak lists none for a person whose clients all have offline
// access.
export async function endBrowserSessions(user: string): Promise<void> {
  const sessions = (await admin(
    "GET",
    `/users/${await userId(user)}/sessions`,
  )) as { id: string }[];
  for (const { id } of sessions) await admin("DELETE", `/sessions/${id}`);
}
