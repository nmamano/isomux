// MCP servers: the real registration store, secret store, sign-in flow and token cache (server/mcp-*.ts, server/secret-store.ts), and the
// real choice of a session's servers and headers. The network is a small one: three hosts and two authorization servers.
// The TLA+ original is formal/mcp/McpConnections.tla.
import { createMcpOAuth } from "../../../server/mcp-oauth.ts";
import { oauthAccessToken } from "../../../server/mcp-oauth-tokens.ts";
import {
  createMcpServerSources,
  mcpServerSecret,
  mcpServersForUserId,
  setMcpOAuthPlaceholderProvider,
  setMcpPlaceholderProvider,
} from "../../../server/mcp-servers.ts";
import { belowStandard } from "../../../shared/agent-access.ts";
import { URLSearchParams, URL } from "../stand-ins/globals.ts";

// The configuration.
const CREDENTIALS: string = "secret"; // "secret" or "oauth"
const SCOPES: string = "office m1 m2";
const SESSIONS: boolean = true;
const MAX_STEPS: number = 4;
const PROXY: string = "up"; // "noCarry": the proxy does not end TLS for the OAuth hosts; "down": no proxy listens

type ScopeName = "office" | "m1" | "m2";
type Host = "api" | "evil" | "mirror";
type By = "owner" | "other"; // a person on their own scope, or an agent or another member's office owner
type Session = "a1" | "a2" | "run";
type Entry = { name: string; url: string; headers: Record<string, string> };

let steps = 0;
let managers: { a1: "m1" | "m2"; a2: "m1" | "m2" } = { a1: "m1", a2: "m2" };
let access: { a1: "standard" | "chat"; a2: "standard" | "chat" } = {
  a1: "standard",
  a2: "standard",
};
let sessions: Record<Session, Entry[] | null> = {
  a1: null,
  a2: null,
  run: null,
};
let withSecret: ScopeName[] = []; // where a person saved the secret, for api only
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a situation in mcp.cases.ts reads it
let sentClient = false;
let faults = { client: false, refresh: false };

const scopeOf = (name: string) =>
  name === "office"
    ? { kind: "office" as const }
    : { kind: "user" as const, userId: name };
const nameOf = (scope: { kind: string; userId?: string }) =>
  scope.kind === "office" ? "office" : scope.userId!;
const urlOf = (scope: ScopeName, host: Host) => `https://${host}.x/${scope}`;
const hostOf = (url: string) => url.slice(8, url.indexOf(".x"));
// mirror is the attacker's, and its metadata names the honest authorization server.
const issuerOf = (host: string) => (host === "evil" ? "evilas" : "as");

// The network: the metadata of each host, and what each authorization server receives.
const answer = (status: number, body: unknown) => ({
  status,
  headers: { get: () => null },
  text: JSON.stringify(body),
});
const fetch = async (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
) => {
  const host = hostOf(url);
  if (url.includes("oauth-protected-resource"))
    return answer(200, {
      resource: `https://${host}.x/${url.split("/").pop()}`,
      authorization_servers: [`https://${issuerOf(host)}.x/`],
    });
  if (url.includes("oauth-authorization-server"))
    return answer(200, {
      issuer: `https://${host}.x/`,
      authorization_endpoint: `https://${host}.x/authorize`,
      token_endpoint: `https://${host}.x/token`,
      registration_endpoint: `https://${host}.x/register`,
      code_challenge_methods_supported: ["S256"],
    });
  if (url.endsWith("/register"))
    return answer(201, { client_id: "registered" });
  if (!url.endsWith("/token")) return answer(401, {});
  const form = new URLSearchParams(init.body!);
  const pasted = /client-for-(\w+)/.exec(
    `${init.headers?.Authorization ?? ""} ${init.body}`,
  );
  if (pasted) sentClient = true;
  const refresh = form.get("refresh_token");
  faults = {
    // A pasted client secret goes only to the authorization server of the host it was pasted for; a refresh token only to its issuer.
    client: faults.client || (pasted !== null && issuerOf(pasted[1]) !== host),
    refresh:
      faults.refresh || (refresh !== null && refresh !== `refresh-${host}`),
  };
  return answer(200, {
    access_token: `token-${hostOf(form.get("resource")!)}`,
    refresh_token: `refresh-${host}`,
  });
};

const sources = createMcpServerSources("/state");
const oauth = createMcpOAuth({
  ...sources,
  fetch: fetch as never,
  redirectUri: () => "https://office.x/back",
  now: () => 1,
});
setMcpPlaceholderProvider((scope, name) =>
  PROXY === "down" ? null : `hidden/${nameOf(scope as never)}/${name}`,
);
setMcpOAuthPlaceholderProvider((scope, name, url) =>
  PROXY === "up" && oauthAccessToken(scope, name, url)
    ? `hiddentoken/${nameOf(scope as never)}`
    : null,
);

const registered = (scope: string) =>
  sources.servers.list(scopeOf(scope)).find((server) => server.name === "n") ??
  null;
const step = (scope: string, make: () => boolean) => {
  if (steps === MAX_STEPS || !SCOPES.includes(scope)) return;
  if (make()) steps = steps + 1;
};

export const saveSecret = (scope: ScopeName) =>
  step(scope, () => {
    if (CREDENTIALS !== "secret" || withSecret.includes(scope)) return false;
    withSecret = [...withSecret, scope];
    return sources.secrets.create(scopeOf(scope), {
      name: "KEY",
      value: `value-${scope}`,
      hosts: ["api.x"],
      form: { kind: "authorization" },
    }).ok;
  });
// An agent asks for one more host: it may only narrow (server/routes/handlers/secrets.ts).
export const widenSecret = (scope: ScopeName) =>
  step(scope, () => {
    if (!withSecret.includes(scope)) return false;
    const before = sources.secrets.list(scopeOf(scope))[0]?.hosts.length;
    sources.secrets.update(
      scopeOf(scope),
      "KEY",
      { hosts: ["api.x", "evil.x"] },
      {
        addHosts: false,
        addApps: false,
        changeExchange: false,
        changeForm: false,
      },
    );
    return sources.secrets.list(scopeOf(scope))[0]?.hosts.length !== before;
  });

export const register = (
  scope: ScopeName,
  host: Host,
  by: By,
  pasted: boolean,
) =>
  step(scope, () => {
    if (by === "owner" && host !== "api") return false;
    if (CREDENTIALS === "secret") {
      if (pasted || host === "mirror") return false;
      return Boolean(
        (
          oauth.create(scopeOf(scope), {
            name: "n",
            url: urlOf(scope, host),
            secret: "KEY",
          }) as any
        ).change?.ok,
      );
    }
    const client = pasted
      ? { clientId: "pasted", clientSecret: `client-for-${host}` }
      : {};
    return Boolean(
      (
        oauth.create(scopeOf(scope), {
          name: "n",
          url: urlOf(scope, host),
          oauth: client,
        }) as any
      ).change?.ok,
    );
  });
export const move = (scope: ScopeName, host: Host, by: By) =>
  step(scope, () => {
    if (
      (by === "owner" && host !== "api") ||
      !registered(scope) ||
      registered(scope)!.url === urlOf(scope, host)
    )
      return false;
    return Boolean(
      (oauth.update(scopeOf(scope), "n", { url: urlOf(scope, host) }) as any)
        .change?.ok,
    );
  });
export const remove = (scope: ScopeName) =>
  step(scope, () => oauth.remove(scopeOf(scope), "n"));

const signInNow = async (scope: ScopeName) => {
  const begun = await oauth.startSignIn(scopeOf(scope), "n", "u");
  if (!begun.ok) return false;
  const state = new URL(begun.authorizationUrl).searchParams.get("state")!;
  return (
    await oauth.finishSignIn(
      "u",
      new URLSearchParams({ state, code: "code" }) as never,
      () => true,
    )
  ).ok;
};
export const signIn = async (scope: ScopeName) => {
  if (
    steps === MAX_STEPS ||
    !SCOPES.includes(scope) ||
    !registered(scope)?.oauth
  )
    return;
  if (await signInNow(scope)) steps = steps + 1;
};
export const refresh = async (scope: ScopeName) => {
  const server = registered(scope);
  if (
    steps === MAX_STEPS ||
    !SCOPES.includes(scope) ||
    !server?.oauth?.signedIn
  )
    return;
  steps = steps + 1;
  await oauth.refresh(scopeOf(scope), server);
};

const memberOf = (session: Session) =>
  session === "run" ? "m2" : managers[session];
// agent-manager.ts and cronjob-manager.ts: the servers are fixed at the start of a session.
export const begin = (session: Session) => {
  if (!SESSIONS || steps === MAX_STEPS || sessions[session]) return;
  const none = session !== "run" && belowStandard(access[session]);
  const entries = none
    ? []
    : (mcpServersForUserId(sources, memberOf(session)) as Entry[]);
  if (entries.length === 0) return;
  steps = steps + 1;
  sessions = { ...sessions, [session]: entries };
};
export const finish = (session: Session) => {
  if (steps === MAX_STEPS || !sessions[session]) return;
  steps = steps + 1;
  sessions = { ...sessions, [session]: null };
};
export const setManager = (agent: "a1" | "a2", member: "m1" | "m2") => {
  if (!SESSIONS || steps === MAX_STEPS || managers[agent] === member) return;
  steps = steps + 1;
  managers = { ...managers, [agent]: member };
  sessions = { ...sessions, [agent]: null }; // a manager change starts a new session
};
export const setAccess = (agent: "a1" | "a2", stop: "standard" | "chat") => {
  if (!SESSIONS || steps === MAX_STEPS || access[agent] === stop) return;
  steps = steps + 1;
  access = { ...access, [agent]: stop };
  sessions = { ...sessions, [agent]: null }; // so does an access change
};

const live = () =>
  (Object.keys(sessions) as Session[]).flatMap((session) =>
    (sessions[session] ?? []).map((entry) => ({ session, entry })),
  );
const headerOf = (entry: Entry) => Object.values(entry.headers).join(" ");
export const onlyNamedAgents = (): boolean =>
  live().every(({ session, entry }) => {
    const scope = entry.url.split("/").pop();
    return (
      (scope === "office" || scope === memberOf(session)) &&
      (session === "run" || access[session] === "standard")
    );
  });
export const noValueInSession = (): boolean =>
  live().every(({ entry }) => !headerOf(entry).includes("value-"));
export const noTokenInEngine = (): boolean =>
  PROXY !== "up" ||
  live().every(({ entry }) => !headerOf(entry).includes("token-"));

// What a tool call of each session, and a press of Test, would send now.
const secretGoes = (scope: string, host: string) =>
  host === "api" && withSecret.includes(scope as ScopeName);
export const valueOnlyToBoundHosts = (): boolean =>
  !faults.client &&
  !faults.refresh &&
  live().every(({ entry }) => {
    const header = headerOf(entry);
    const host = hostOf(entry.url);
    const scope = entry.url.split("/").pop()!;
    const hidden = /hidden\/(\w+)\/KEY/.exec(header);
    if (hidden) {
      // The proxy swaps it only on a host that the secret lists now.
      const lists = sources.secrets
        .list(scopeOf(hidden[1]))[0]
        ?.hosts.includes(`${host}.x`);
      return !lists || secretGoes(hidden[1], host);
    }
    const value = /value-(\w+)/.exec(header);
    if (value) return secretGoes(value[1], host);
    const token = header.includes("hiddentoken/")
      ? oauthAccessToken(scopeOf(scope), "n", entry.url)
      : /token-\w+/.exec(header)?.[0];
    return !token || token === `token-${host}`;
  }) &&
  SCOPES.split(" ").every((scope) => {
    const server = registered(scope);
    if (!server?.secret) return true;
    const test = mcpServerSecret(sources, scopeOf(scope), server);
    return !test.ok || !test.secret || secretGoes(scope, hostOf(server.url));
  });
