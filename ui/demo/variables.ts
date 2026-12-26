// The demo's managed variables, the office's and a member's.
import { nextVariableNotes } from "../../shared/connection-notes.ts";
import { ApiError } from "../api.ts";
import { demoMemberSignedIn } from "./providers.ts";
import { type DemoCall, NO_ROUTE, users } from "./state.ts";

export const demoManagedEnv: Record<string, Record<string, string>> = {};
export let demoManagedOfficeEnv: Record<string, string> = {};
// The variables' usage notes (integrations A4), by "office" or a user id.
export const demoEnvNotes: Record<string, Record<string, string>> = {};

// A PUT of the variables, with the server's note rule.
function saveDemoEnv(key: string, body: unknown): Record<string, string> {
  const req = (body ?? {}) as {
    values?: Record<string, string>;
    notes?: unknown;
  };
  const values = { ...(req.values ?? {}) };
  const notes = nextVariableNotes(values, req.notes, demoEnvNotes[key] ?? {});
  if (!notes.ok)
    throw new ApiError(400, "invalid_env", "a note is not valid", {
      code: "invalid_env",
    });
  demoEnvNotes[key] = { ...notes.notes };
  return values;
}

// One variable set (PUT) or removed (DELETE) in the map under `key`, as
// userEnv.set/remove and officeEnv.set/remove do. Returns the new values.
function saveDemoEnvOne(
  key: string,
  current: Record<string, string>,
  method: "PUT" | "DELETE",
  name: string,
  body: unknown,
): Record<string, string> {
  const values = { ...current };
  const notes = { ...(demoEnvNotes[key] ?? {}) };
  if (method === "DELETE") {
    if (!(name in values)) throw new ApiError(404, "not_found", "Not found");
    delete values[name];
    delete notes[name];
  } else {
    const b = (body ?? {}) as { value?: unknown; note?: unknown };
    if (typeof b.value !== "string")
      throw new ApiError(400, "invalid_env", "the value is not valid");
    values[name] = b.value;
    if (typeof b.note === "string" && b.note.trim()) notes[name] = b.note;
    else delete notes[name];
  }
  return saveDemoEnv(key, { values, notes });
}

export function variableRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    case "GET /api/office/env":
      return {
        mode: "managed",
        values: demoManagedOfficeEnv,
        notes: demoEnvNotes.office ?? {},
      };
    // officeEnv.names - every member reads the office's names and notes.
    case "GET /api/office/env/names":
      return {
        variables: Object.keys(demoManagedOfficeEnv)
          .sort((a, b) => a.localeCompare(b))
          .map((name) => ({
            name,
            note: demoEnvNotes.office?.[name] ?? null,
          })),
      };
  }
  const userEnvMatch = pathname.match(/^\/api\/users\/([^/]+)\/env$/);
  if (userEnvMatch) {
    const uname = decodeURIComponent(userEnvMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    if (method === "GET") {
      return {
        mode: "managed",
        values: demoManagedEnv[existing.id] ?? {},
        notes: demoEnvNotes[existing.id] ?? {},
      };
    }
    if (method === "PUT") {
      demoManagedEnv[existing.id] = saveDemoEnv(existing.id, body);
      return undefined;
    }
  }
  // One variable set or removed (Lead, 2026-10-13, option B): the member's
  // own, or an owner on a member's. Only the server checks who may.
  const userEnvOneMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/env\/([^/]+)$/,
  );
  if (
    userEnvOneMatch &&
    userEnvOneMatch[2] !== "names" &&
    (method === "PUT" || method === "DELETE")
  ) {
    const uname = decodeURIComponent(userEnvOneMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    demoManagedEnv[existing.id] = saveDemoEnvOne(
      existing.id,
      demoManagedEnv[existing.id] ?? {},
      method,
      decodeURIComponent(userEnvOneMatch[2]),
      body,
    );
    return undefined;
  }
  // officeEnv.set / officeEnv.remove - the office card saves one variable at
  // a time too.
  const officeEnvOneMatch = pathname.match(/^\/api\/office\/env\/([^/]+)$/);
  if (
    officeEnvOneMatch &&
    officeEnvOneMatch[1] !== "names" &&
    (method === "PUT" || method === "DELETE")
  ) {
    demoManagedOfficeEnv = saveDemoEnvOne(
      "office",
      demoManagedOfficeEnv,
      method,
      decodeURIComponent(officeEnvOneMatch[1]),
      body,
    );
    return undefined;
  }
  // userEnv.names - the office owner's name-only read of another user's managed
  // variables. Listed after the bare /env route (different segment count, so the
  // order is for readers, not for the matcher). Names only: the demo drops the
  // values here exactly as the server does.
  const userEnvNamesMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/env\/names$/,
  );
  if (userEnvNamesMatch && method === "GET") {
    const uname = decodeURIComponent(userEnvNamesMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    return {
      names: Object.keys(demoManagedEnv[existing.id] ?? {}).sort(),
      notes: { ...(demoEnvNotes[existing.id] ?? {}) },
      providers: (["claude", "codex"] as const).map((provider) => ({
        provider,
        status: demoMemberSignedIn(existing.name).includes(provider)
          ? "connected"
          : "not_connected",
      })),
    };
  }
  return NO_ROUTE;
}
