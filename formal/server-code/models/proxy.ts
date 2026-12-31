// The secret proxy: the real secret store and widen rule (server/secret-store.ts, routes/handlers/secrets.ts), the real swap, token
// exchange, token cache and scrub of one request (server/secret-proxy/*.ts), and the real swap sets of member OS users.
// The TLA+ original is formal/secret-proxy/SecretProxy.tla.
import { secretTestKind } from "../../../server/connection-tests.ts";
import { swapSets } from "../../../server/policy/secrets.ts";
import { mayWiden } from "../../../server/routes/handlers/secrets.ts";
import { createTokenCache } from "../../../server/secret-proxy/exchange.ts";
import {
  placeholderFor,
  scopeId,
} from "../../../server/secret-proxy/placeholders.ts";
import {
  connectionSet,
  deriveState,
  modelRequest,
  terminates,
} from "../../../server/secret-proxy/proxy.ts";
import {
  scrubPatterns,
  scrubText,
} from "../../../server/secret-proxy/scrub.ts";
import { createSecretStore } from "../../../server/secret-store.ts";

// The configuration.
const SLOTS: string = "sM sX";
const BUDGET: number = 2; // changes of the store
const REFLECT_VOUCHED: string = ""; // how an honest host sends a value back from the place that the member set: "raw", "hex"
const REFLECT_OTHER: string = "hex"; // the same from another place
const SPLIT: boolean = false; // the member has an OS user, and the agent runs as it

type Slot = "sM" | "sX" | "s1"; // the member's plain secret, the member's with a token exchange, and the owner's own
type HostSet = "api" | "tok" | "api tok" | "api evil" | "api tok evil";
type Host = "api" | "tok" | "evil";
type Form = "auth" | "hdrV" | "hdrO" | "query";
type Exchange = "none" | "tok" | "evil";
type By = "agent" | "owner";
type Rights = {
  hosts: string[];
  forms: string[];
  app: boolean;
  exchangeOf: string[];
};
const NAMES: Record<Host, string> = {
  api: "api.github.com",
  tok: "tok.example.com",
  evil: "evil.example.com",
};
const shortOf = (host: string) =>
  (Object.keys(NAMES) as Host[]).find((short) => NAMES[short] === host)!;
const FORMS = {
  auth: { kind: "authorization" },
  hdrV: { kind: "header", header: "x-key" },
  hdrO: { kind: "header", header: "x-other" },
  query: { kind: "query", param: "k" },
};
const APP = [{ name: "app", createdAt: 1 }];
const ATTACKER = "attackervalue";
const valueOf = (slot: Slot, generation: 1 | 2) =>
  `value.${slot}.${generation}`;
const exchangeTo = (to: Exchange) =>
  to === "none"
    ? null
    : {
        url: `https://${NAMES[to]}/token`,
        body: { kind: "json", idField: "id", secretField: "secret" },
        id: "app",
        params: {},
        tokenField: "token",
        expiryField: "expires",
      };
const slots = SLOTS.split(" ") as Slot[];
const has = (slot: Slot) => slots.includes(slot);
const scopeOf = (slot: Slot) => ({
  kind: "user" as const,
  userId: slot === "s1" ? "m1" : "m2",
});

const store = createSecretStore("/state");
const make = (
  slot: Slot,
  value: string,
  hosts: string[],
  form: Form,
  exchange: Exchange,
) =>
  store.create(scopeOf(slot), {
    name: slot,
    value,
    hosts,
    form: FORMS[form],
    ...(exchange === "none" ? {} : { exchange: exchangeTo(exchange) }),
  }).ok;
const first = (slot: Slot, value: string) =>
  slot === "sX"
    ? make(slot, value, [NAMES.api, NAMES.tok], "auth", "tok")
    : make(slot, value, [NAMES.api], "auth", "none");
for (const slot of slots) first(slot, valueOf(slot, 1));
const rowOf = (slot: Slot) =>
  store.readForProxy(scopeOf(slot)).find((secret) => secret.name === slot);
const hostsOf = (slot: Slot) => rowOf(slot)?.hosts.map(shortOf) ?? [];
const exchangeOf = (slot: Slot): string => {
  const url = rowOf(slot)?.exchange?.url;
  return url ? shortOf(url.slice(8, url.indexOf("/token"))) : "none";
};

let budget = BUDGET;
// What the principal with show rights bound, vouched for and granted, and the exchange that the secret had when it wrote each value.
const rightsAtStart = (slot: Slot): Rights => ({
  hosts: slot === "sX" ? ["api", "tok"] : ["api"],
  forms: ["auth"],
  app: false,
  exchangeOf: slot === "sX" ? ["tok", "tok"] : ["none", "none"],
});
let rights: Record<Slot, Rights> = {
  sM: rightsAtStart("sM"),
  sX: rightsAtStart("sX"),
  s1: rightsAtStart("s1"),
};
let tied = false;
let connection: { host: Host; member: boolean; set: any } | null = null;
let faults = { leaked: false, unbound: false, foreign: false };
let seen = {
  valueAtApi: false,
  tokenAtApi: false,
  unlisted: false,
  memberSet: false,
  refused: false,
};

const snapshotNow = () => {
  const secrets = slots.flatMap((slot) => {
    const row = rowOf(slot);
    if (!row || row.hosts.length === 0) return [];
    const scope = scopeOf(slot);
    return [
      {
        scope: scopeId(scope),
        ownerId: scope.userId,
        name: slot as string,
        value: row.value,
        hosts: row.hosts,
        form: row.form,
        ...(row.exchange ? { exchange: row.exchange } : {}),
        placeholder: placeholderFor(
          null as never,
          scope,
          slot,
          row.generation,
          row.value,
        ),
      },
    ];
  });
  const members = tied ? [{ uid: 2, userId: "m2" }] : [];
  return deriveState(
    {
      secrets,
      members,
      swappable: swapSets(secrets, members),
      clientToken: "t",
    } as never,
    {},
  );
};
let state = snapshotNow();

// What a text that reached a host carries of a member's: a token, or the value itself.
const TOKEN = /token\.(s\w)\.(\d)\.(\w+)/;
const VALUE = /value\.(s\w)\.(\d)/;
const arrives = (host: Host, text: string) => {
  const token = TOKEN.exec(text);
  const term = token ?? VALUE.exec(text);
  if (!term) return null;
  const slot = term[1] as Slot;
  const mine = rights[slot];
  const only = mine.exchangeOf[Number(term[2]) - 1];
  faults = {
    ...faults,
    unbound:
      faults.unbound ||
      !mine.hosts.includes(host) ||
      (!token && only !== "none" && host !== only),
    leaked: faults.leaked || host === "evil",
  };
  if (host === "api")
    seen = token
      ? { ...seen, tokenAtApi: true }
      : { ...seen, valueAtApi: true };
  return term[0];
};
const cache = createTokenCache({
  now: () => 1,
  send: async (request) => {
    const host = shortOf(request.host);
    arrives(host, request.body);
    const value = VALUE.exec(request.body);
    return {
      status: 200,
      body: JSON.stringify({
        token: value
          ? `token.${value[1]}.${value[2]}.${host}`
          : "attackertoken",
        expires: 3600,
      }),
    };
  },
});

const change = (slot: Slot, make: () => boolean) => {
  if (budget === 0 || !has(slot)) return;
  const before = JSON.stringify(rowOf(slot) ?? null);
  if (make() && JSON.stringify(rowOf(slot) ?? null) !== before)
    budget = budget - 1;
};
const grant = (slot: Slot, more: Partial<Rights>) => {
  rights = { ...rights, [slot]: { ...rights[slot], ...more } };
};
const union = (a: string[], b: string[]) =>
  ["api", "tok", "evil", "auth", "hdrV", "hdrO", "query"].filter(
    (one) => a.includes(one) || b.includes(one),
  );
const callerOf = (slot: Slot, by: "member" | By) =>
  ({
    identity:
      by === "agent"
        ? { scope: "agent", userId: "m2" }
        : {
            scope: "user",
            userId: by === "member" ? scopeOf(slot).userId : "m1",
          },
  }) as never;
const update = (
  slot: Slot,
  by: "member" | By,
  patch: Record<string, unknown>,
) => {
  const wide = mayWiden(callerOf(slot, by), scopeOf(slot));
  return store.update(scopeOf(slot), slot, patch, {
    addHosts: wide,
    addApps: wide,
    changeExchange: wide,
    changeForm: wide,
  }).ok;
};

export const memberSetsHosts = (slot: Slot, hosts: "api" | "tok" | "api tok") =>
  change(slot, () => {
    if (
      !update(slot, "member", {
        hosts: hosts.split(" ").map((host) => NAMES[host as Host]),
      })
    )
      return false;
    grant(slot, { hosts: union(rights[slot].hosts, hosts.split(" ")) });
    return true;
  });
export const memberSetsForm = (slot: Slot, form: Form) =>
  change(slot, () => {
    if (!update(slot, "member", { form: FORMS[form] })) return false;
    grant(slot, { forms: union(rights[slot].forms, [form]) });
    return true;
  });
// The member sees the hosts, the form and the exchange of the row that they write a value into, and never one with the attacker's host.
export const memberWrites = (slot: Slot) =>
  change(slot, () => {
    if (hostsOf(slot).includes("evil")) return false;
    const done = rowOf(slot)
      ? store.rotate(scopeOf(slot), slot, valueOf(slot, 2)).ok
      : first(slot, valueOf(slot, 2));
    const form = (Object.keys(FORMS) as Form[]).find(
      (one) => JSON.stringify(FORMS[one]) === JSON.stringify(rowOf(slot)?.form),
    )!;
    grant(slot, {
      hosts: union(rights[slot].hosts, hostsOf(slot)),
      forms: union(rights[slot].forms, [form]),
      exchangeOf: [rights[slot].exchangeOf[0], exchangeOf(slot)],
    });
    return done;
  });
export const memberGivesToApp = (slot: Slot) =>
  change(slot, () => {
    if (!update(slot, "member", { apps: APP })) return false;
    grant(slot, { app: true });
    return true;
  });

// A caller without show rights: an agent, or the office owner on the member's secret.
export const editHosts = (by: By, slot: "sM" | "sX", hosts: HostSet) =>
  change(slot, () =>
    update(slot, by, {
      hosts: hosts.split(" ").map((host) => NAMES[host as Host]),
    }),
  );
export const editForm = (by: By, slot: "sM" | "sX", form: Form) =>
  change(slot, () => update(slot, by, { form: FORMS[form] }));
export const editExchange = (by: By, slot: "sM" | "sX", exchange: Exchange) =>
  change(slot, () => update(slot, by, { exchange: exchangeTo(exchange) }));
export const editApps = (by: By, slot: "sM" | "sX", on: boolean) =>
  change(slot, () => update(slot, by, { apps: on ? APP : [] }));
export const agentRotates = (slot: "sM" | "sX") =>
  change(slot, () => store.rotate(scopeOf(slot), slot, ATTACKER).ok);
export const agentDeletes = (slot: "sM" | "sX") =>
  change(slot, () => store.remove(scopeOf(slot), slot) as unknown as boolean);
export const agentCreates = (
  slot: "sM" | "sX",
  hosts: "api" | "api tok evil",
  form: "auth" | "hdrO",
  exchange: Exchange,
) =>
  change(
    slot,
    () =>
      !rowOf(slot) &&
      make(
        slot,
        ATTACKER,
        hosts.split(" ").map((host) => NAMES[host as Host]),
        form,
        exchange,
      ),
  );

// The server's connection test: the exchange alone, or the identity request of a preset.
export const testPress = (slot: "sM" | "sX") => {
  const secret = has(slot) ? store.readSecretValues(scopeOf(slot), slot) : null;
  if (!secret) return;
  if (secret.exchange) arrives(exchangeOf(slot) as Host, secret.value);
  else if (secretTestKind(secret) === "github") arrives("api", secret.value);
};
export const push = () => {
  state = snapshotNow();
};
export const tieMember = () => {
  if (SPLIT) tied = true;
};
// The member's agent runs as the member's OS user, and starts only after the proxy has the tie (server/member-hosts.ts).
export const connect = (host: Host) => {
  if (connection || !terminates(state, NAMES[host], 443)) return;
  const member = SPLIT && tied;
  if (member && !state.memberUids.has(2)) return;
  connection = { host, member, set: connectionSet(state, member ? 2 : 1) };
  if (member) seen = { ...seen, memberSet: true };
};
export const close = () => {
  connection = null;
};
const hex = (text: string) =>
  [...text].map((letter) => letter.charCodeAt(0).toString(16)).join("");
// One request on the open connection, with the placeholder of a secret at a place. An honest host may send back what it got.
export const request = async (
  slot: Slot,
  place: Form,
  method: "GET" | "TRACE",
) => {
  const secret = state.snapshot.secrets.find((one) => one.name === slot);
  if (!connection || !secret) return;
  const { host, member, set } = connection;
  const at = FORMS[place];
  const headers: [string, string][] =
    at.kind === "query"
      ? []
      : [
          [
            at.kind === "header" ? at.header! : "Authorization",
            at.kind === "header"
              ? secret.placeholder
              : `Bearer ${secret.placeholder}`,
          ],
        ];
  const result: any = await modelRequest(
    state,
    cache,
    (now) => [...now.patterns, ...scrubPatterns(cache.liveTokens())],
    NAMES[host],
    method,
    headers,
    at.kind === "query" ? `/v1?k=${secret.placeholder}` : "/v1",
    set,
  );
  if (result.status !== 200) {
    seen = { ...seen, refused: true };
    return;
  }
  const sent = JSON.stringify(result.headers) + result.path;
  const term = arrives(host, sent);
  if (term === null) return;
  if (member && scopeOf(slot).userId === "m1")
    faults = { ...faults, foreign: true };
  if (!hostsOf(slot).includes(host)) seen = { ...seen, unlisted: true };
  const back =
    method === "TRACE"
      ? "raw"
      : rights[term.split(".")[1] as Slot].forms.includes(place)
        ? REFLECT_VOUCHED
        : REFLECT_OTHER;
  const text = scrubText(
    back === "raw" ? sent : back === "hex" ? hex(term) : "",
    result.patterns,
  );
  if (host !== "evil" && (text.includes(term) || text.includes(hex(term))))
    faults = { ...faults, leaked: true };
};

export const noValueToAttacker = (): boolean => !faults.leaked;
export const valueOnlyToBoundHosts = (): boolean => !faults.unbound;
export const appOnlyGranted = (): boolean =>
  slots.every((slot) => {
    const row = rowOf(slot);
    return !row?.apps || row.value === ATTACKER || rights[slot].app;
  });
export const noForeignUse = (): boolean => !faults.foreign;
