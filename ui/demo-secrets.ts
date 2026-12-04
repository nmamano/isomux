// The demo's secrets routes (secrets.* and officeSecrets.*). The demo keeps
// no value at all: it validates the value and drops it, so nothing in the
// browser can return one. Show answers with a fixed stand-in that says so.

import {
  checkModelKeyHosts,
  checkSecretExchange,
  checkSecretForm,
  checkSecretHosts,
  checkSecretName,
  checkSecretValue,
  isAppReservedSecretName,
  SECRET_EXCHANGE_CHANGE_REFUSED,
  SECRET_FORM_CHANGE_REFUSED,
  SECRET_MAX_APPS,
  secretFieldErrorMessage,
  type ExchangeSpec,
  type SecretFieldError,
} from "../shared/secret-hosts.ts";
import { checkConnectionNote } from "../shared/connection-notes.ts";
import type { SecretWire } from "../shared/contract-shapes.ts";
import { ApiError, type ApiMethod } from "./api.ts";

const scopes = new Map<string, SecretWire[]>();

export const DEMO_SHOWN_VALUE = "the-demo-keeps-no-values";

// Who is asking: the demo session's user id and whether they own the office.
export type DemoViewer = { userId: string | null; owner: boolean };

// The same codes and detail fields as server/routes/handlers/secrets.ts.
function refuse(error: SecretFieldError): never {
  const message = secretFieldErrorMessage(error);
  if (error.reason === "never_listed")
    throw new ApiError(422, "host_not_allowed", message, {
      code: "host_not_allowed",
      field: error.field,
      host: error.host,
    });
  throw new ApiError(400, "invalid_secret", message, {
    code: "invalid_secret",
    field: error.field,
    reason: error.reason,
  });
}

// The apps field (task c7007f8b) as names, or the server's refusal. The demo
// does not check that an app exists.
function appsOf(apps: unknown): string[] {
  if (apps === undefined) return [];
  if (!Array.isArray(apps) || !apps.every((a) => typeof a === "string"))
    refuse({ field: "apps", reason: "invalid" });
  const names = [...new Set(apps)].sort();
  if (names.length > SECRET_MAX_APPS)
    refuse({ field: "apps", reason: "too_long" });
  return names;
}

// An exchange as one string, its params in name order, for a comparison.
function exchangeKey(exchange: ExchangeSpec | undefined): string {
  if (!exchange) return "";
  const params = Object.entries(exchange.params).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return JSON.stringify({ ...exchange, params });
}

// Answers a secrets route, or returns undefined for any other path. `userId`
// resolves a username, or null for an unknown one.
export function demoSecretsRoute(
  method: ApiMethod,
  pathname: string,
  body: unknown,
  userId: (username: string) => string | null,
  viewer: DemoViewer = { userId: null, owner: true },
): { handled: true; result: unknown } | undefined {
  const match =
    pathname.match(
      /^\/api\/office\/secrets(?:\/([^/]+))?(\/value|\/reissue)?$/,
    ) ??
    pathname.match(
      /^\/api\/users\/([^/]+)\/secrets(?:\/([^/]+))?(\/value|\/reissue)?$/,
    );
  if (!match) return undefined;
  const office = pathname.startsWith("/api/office/");
  let key = "office";
  let name: string | undefined = match[1];
  let value = match[2];
  if (!office) {
    const id = userId(decodeURIComponent(match[1]));
    if (!id) throw new ApiError(404, "not_found", "Not found");
    key = id;
    name = match[2];
    value = match[3];
  }
  name = name === undefined ? undefined : decodeURIComponent(name);
  const list = scopes.get(key) ?? [];
  scopes.set(key, list);
  const b = (body ?? {}) as Record<string, unknown>;
  const now = Date.now();

  if (name === undefined) {
    // A member reads the office's secrets as names, hosts and notes.
    if (method === "GET")
      return {
        handled: true,
        result: {
          secrets:
            office && !viewer.owner
              ? list.map(({ name, hosts, note }) => ({ name, hosts, note }))
              : list,
        },
      };
    if (method !== "POST") return undefined;
    const fieldError = checkSecretName(b.name) ?? checkSecretValue(b.value);
    if (fieldError) refuse(fieldError);
    const apps = appsOf(b.apps);
    const hosts = checkSecretHosts(b.hosts, { allowEmpty: apps.length > 0 });
    if (!hosts.ok) refuse(hosts.error);
    const modelKey = checkModelKeyHosts(b.name as string, hosts.hosts);
    if (modelKey) refuse(modelKey);
    if (apps.length > 0 && isAppReservedSecretName(b.name as string))
      refuse({ field: "name", reason: "reserved" });
    let exchange: ExchangeSpec | undefined;
    if (b.exchange !== undefined) {
      const checked = checkSecretExchange(b.exchange, hosts.hosts);
      if (!checked.ok) refuse(checked.error);
      exchange = checked.exchange;
    }
    const form = checkSecretForm(b.form, { exchange: exchange !== undefined });
    if (!form.ok) refuse(form.error);
    const note = checkConnectionNote(b.note ?? null);
    if (!note.ok) refuse({ field: "note", reason: note.reason });
    if (list.some((s) => s.name === b.name))
      throw new ApiError(
        409,
        "secret_exists",
        "a secret with this name exists",
      );
    const secret: SecretWire = {
      name: b.name as string,
      hosts: hosts.hosts,
      form: form.form,
      ...(exchange ? { exchange } : {}),
      createdAt: now,
      valueSetAt: now,
      updatedAt: now,
      note: note.note,
      apps,
    };
    list.push(secret);
    list.sort((a, c) => a.name.localeCompare(c.name));
    return { handled: true, result: { secret } };
  }

  const index = list.findIndex((s) => s.name === name);
  if (index === -1) throw new ApiError(404, "not_found", "Not found");
  const secret = list[index];
  if (value === "/reissue") {
    if (method !== "POST") return undefined;
    secret.updatedAt = now;
    return { handled: true, result: { secret } };
  }
  // Show: the secret's own member, or an owner on an office secret.
  if (value === "/value" && method === "GET") {
    const allowed = office ? viewer.owner : key === viewer.userId;
    if (!allowed) throw new ApiError(403, "forbidden", "Forbidden");
    return { handled: true, result: { value: DEMO_SHOWN_VALUE } };
  }
  if (value) {
    if (method !== "PUT") return undefined;
    const valueError = checkSecretValue(b.value);
    if (valueError) refuse(valueError);
    secret.valueSetAt = now;
    secret.updatedAt = now;
    return { handled: true, result: { secret } };
  }
  if (method === "DELETE") {
    list.splice(index, 1);
    return { handled: true, result: undefined };
  }
  if (method !== "PATCH") return undefined;
  const apps = b.apps === undefined ? secret.apps : appsOf(b.apps);
  let hosts = secret.hosts;
  if (b.hosts !== undefined) {
    const checked = checkSecretHosts(b.hosts, { allowEmpty: true });
    if (!checked.ok) refuse(checked.error);
    hosts = checked.hosts;
  }
  // A secret needs a host or an app.
  if (hosts.length === 0 && apps.length === 0)
    refuse({ field: "hosts", reason: "invalid" });
  if (apps.length > 0 && isAppReservedSecretName(secret.name))
    refuse({ field: "name", reason: "reserved" });
  const modelKey = checkModelKeyHosts(secret.name, hosts);
  if (modelKey) refuse(modelKey);
  // The exchange as the server keeps it: null removes it, and its token
  // address's host stays among the hosts.
  let exchange = secret.exchange;
  if (b.exchange === null) exchange = undefined;
  else if (b.exchange !== undefined || exchange) {
    const checked = checkSecretExchange(b.exchange ?? exchange, hosts);
    if (!checked.ok) refuse(checked.error);
    exchange = checked.exchange;
  }
  let form = secret.form;
  if (b.form !== undefined) {
    const checked = checkSecretForm(b.form, { exchange: true });
    if (!checked.ok) refuse(checked.error);
    form = checked.form;
  }
  if (form.kind === "query" && !exchange)
    refuse({ field: "form", reason: "invalid" });
  // An owner on another member's secret only narrows it, as on a server
  // (secrets.ts mayWiden): no host or app added, the exchange and the form
  // as they are.
  if (!office && viewer.userId !== null && key !== viewer.userId) {
    if (hosts.some((host) => !secret.hosts.includes(host)))
      throw new ApiError(403, "secret_host_add_refused", "Forbidden");
    if (apps.some((app) => !secret.apps.includes(app)))
      throw new ApiError(403, "secret_app_add_refused", "Forbidden");
    if (exchangeKey(exchange) !== exchangeKey(secret.exchange))
      throw new ApiError(403, SECRET_EXCHANGE_CHANGE_REFUSED, "Forbidden");
    if (JSON.stringify(form) !== JSON.stringify(secret.form))
      throw new ApiError(403, SECRET_FORM_CHANGE_REFUSED, "Forbidden");
  }
  secret.hosts = hosts;
  secret.apps = apps;
  secret.form = form;
  if (exchange) secret.exchange = exchange;
  else delete secret.exchange;
  if (b.note !== undefined) {
    const note = checkConnectionNote(b.note);
    if (!note.ok) refuse({ field: "note", reason: note.reason });
    secret.note = note.note;
  }
  secret.updatedAt = now;
  return { handled: true, result: { secret } };
}

// The hosts of a demo secret, for the demo's MCP servers (demo-mcp-servers.ts).
// `key` is "office" or a user id.
export function demoSecretHosts(key: string, name: string): string[] | null {
  return scopes.get(key)?.find((s) => s.name === name)?.hosts ?? null;
}
