// Public apps (task 505d8d4f): anyone with the address of a public app opens
// it without signing in. This module is the switch and the door.
//
// The door opens only for an app whose record says public, whose record says
// isolated, and whose running process is proved to be in its sandbox. Every
// doubt closes it.

import { isIsolated, type SetIsolatedResult } from "./app-isolation.ts";
import { AppRegistryError, type AppRegistry } from "./app-registry.ts";
import { hasMemberOsUser } from "./member-os-users.ts";
import { errMessage } from "../shared/errors.ts";
import type { AppErrorCode } from "../shared/contract-shapes.ts";
import type { AppRecord } from "../shared/types.ts";

// open: a stranger may come in. down: the app is public, but it does not run
// in its sandbox now. closed: the app is private.
export type PublicDoor = "open" | "down" | "closed";

export type SetPublicResult =
  | { ok: true; app: AppRecord }
  // null: there is no app of that name.
  | { ok: false; code: AppErrorCode | null; error: string };

export interface AppPublicDeps {
  registry: Pick<AppRegistry, "get" | "update">;
  // One registration of a name (app-lifecycle.ts appRegistrationKey).
  registrationKey(app: AppRecord): string;
  // The app's public address, or null.
  publicUrl(app: AppRecord): string | null;
  running(name: string): boolean;
  isolationActive(name: string): boolean;
  // A switch runs for the app (app-isolation.ts isolationChanging).
  changing(name: string): boolean;
  switchIsolation(name: string, on: boolean): Promise<SetIsolatedResult>;
  // Ends every open request and socket of a stranger.
  closeStrangers(app: AppRecord): void;
  now(): number;
}

export interface AppPublic {
  door(app: AppRecord): PublicDoor;
  // Why the app cannot be made public now, by the checks that take no time;
  // null when it can.
  refusal(app: AppRecord): Extract<SetPublicResult, { ok: false }> | null;
  // stillAllowed: the caller authorized again now. A no keeps the app private.
  publish(
    name: string,
    createdAt: number,
    stillAllowed: () => boolean,
  ): Promise<SetPublicResult>;
  // `closed`: called when the app is private, before it leaves its sandbox.
  unpublish(
    name: string,
    closed?: (app: AppRecord) => void,
  ): Promise<SetPublicResult>;
}

// The longest a request trusts an earlier proof of the sandbox: the proof
// runs systemctl. An app leaves its sandbox only after its record is private,
// and the record is read on each request.
export const DOOR_PROOF_MS = 1_500;

export function createAppPublic(deps: AppPublicDeps): AppPublic {
  const { registry } = deps;
  // The last proof of each registration.
  const proofs = new Map<string, { at: number; ok: boolean }>();
  // Registrations that a member made private in this process. It holds the
  // door also when the record could not be written; only a written
  // `public: true` takes it away.
  const closed = new Set<string>();
  // How often each registration was made private, so that a publish that waits
  // for the sandbox sees one that came in between.
  const offs = new Map<string, number>();

  function proved(app: AppRecord, key: string): boolean {
    const now = deps.now();
    for (const [other, proof] of proofs)
      if (now < proof.at || now - proof.at >= DOOR_PROOF_MS)
        proofs.delete(other);
    const known = proofs.get(key);
    if (known) return known.ok;
    let ok = false;
    try {
      ok = deps.isolationActive(app.name);
    } catch (error) {
      console.error(
        `[app-public] "${app.name}": the sandbox could not be checked: ${errMessage(error)}`,
      );
    }
    proofs.set(key, { at: now, ok });
    return ok;
  }

  function door(app: AppRecord): PublicDoor {
    if (app.public !== true || !isIsolated(app)) return "closed";
    const key = deps.registrationKey(app);
    if (closed.has(key)) return "closed";
    return proved(app, key) ? "open" : "down";
  }

  function refusal(app: AppRecord): Refused | null {
    if (deps.changing(app.name))
      return refused(
        "app_changing",
        "the app is moving into or out of its sandbox; try again in a minute",
      );
    if (deps.publicUrl(app) === null)
      return refused(
        "no_public_address",
        "a public app needs an office with an https address on its own domain name. This office has none, or its address works only in a private network",
      );
    if (!deps.running(app.name))
      return refused("app_not_running", "start the app first");
    return null;
  }

  async function publish(
    name: string,
    createdAt: number,
    stillAllowed: () => boolean,
  ): Promise<SetPublicResult> {
    const before = registry.get(name);
    if (!before) return NO_APP;
    if (before.createdAt !== createdAt) return CHANGED;
    const key = deps.registrationKey(before);
    if (before.public === true && isIsolated(before) && !closed.has(key))
      return { ok: true, app: before };
    const refusedNow = refusal(before);
    if (refusedNow) return refusedNow;

    const offsBefore = offs.get(key) ?? 0;
    const wasIsolated = isIsolated(before);
    // Only an app that this call moved in goes out again.
    const undo = async (): Promise<void> => {
      if (!wasIsolated) await deps.switchIsolation(name, false);
    };
    const moved = await deps.switchIsolation(name, true);

    // The wait is over: everything is read again, and from here to the write
    // nothing else runs.
    const app = registry.get(name);
    if (!app) return NO_APP;
    if (deps.registrationKey(app) !== key || app.createdAt !== createdAt)
      return CHANGED;
    if ((offs.get(key) ?? 0) !== offsBefore) {
      // The member who made it private was told that it is. This call has the
      // app in its hands, so it moves the app out.
      if (isIsolated(app)) await deps.switchIsolation(name, false);
      return refused(
        "made_private",
        "a member made the app private before the move ended, so it stays private",
      );
    }
    if (!moved.ok)
      return refused("sandbox_failed", `the app stays private: ${moved.error}`);
    proofs.delete(key);
    if (!isIsolated(app) || !proved(app, key)) {
      await undo();
      return refused(
        "sandbox_failed",
        "the app stays private: Isomux could not confirm that it runs in its sandbox. Restart the app and try again",
      );
    }
    if (!stillAllowed()) {
      await undo();
      return refused(
        "app_changed",
        "the app stays private: you may no longer make it public",
      );
    }
    try {
      const opened = registry.update(name, { public: true });
      if (!opened) return NO_APP;
      closed.delete(key);
      return { ok: true, app: opened };
    } catch (error) {
      await undo();
      return refused(
        error instanceof AppRegistryError ? error.code : "persist_failed",
        `the app stays private: ${errMessage(error)}`,
      );
    }
  }

  async function unpublish(
    name: string,
    onClosed?: (app: AppRecord) => void,
  ): Promise<SetPublicResult> {
    const before = registry.get(name);
    if (!before) return NO_APP;
    const key = deps.registrationKey(before);
    offs.set(key, (offs.get(key) ?? 0) + 1);
    closed.add(key);
    proofs.delete(key);
    deps.closeStrangers(before);
    let app = before;
    if (before.public !== undefined) {
      try {
        const stored = registry.update(name, { public: false });
        if (!stored) return NO_APP;
        app = stored;
      } catch (error) {
        // A record that says public must not leave its sandbox.
        return refused(
          error instanceof AppRegistryError ? error.code : "persist_failed",
          `the app is private now, but Isomux could not save that: ${errMessage(error)}. After the next office restart it is public again, so make it private again before that`,
        );
      }
    }
    onClosed?.(app);
    // The switch that runs ends with the app out of its sandbox: another
    // unpublish, or a publish that sees this call when its wait ends.
    if (deps.changing(name) || !isIsolated(app)) return { ok: true, app };
    const moved = await deps.switchIsolation(name, false);
    if (!moved.ok)
      return refused(
        "sandbox_failed",
        `the app is private, but it could not leave its sandbox: ${moved.error}. Make it private again to retry`,
      );
    return { ok: true, app: moved.app };
  }

  return { door, refusal, publish, unpublish };
}

type Refused = Extract<SetPublicResult, { ok: false }>;

function refused(code: AppErrorCode, error: string): Refused {
  return { ok: false, code, error };
}

const NO_APP: Refused = {
  ok: false,
  code: null,
  error: "there is no app of that name",
};
const CHANGED = refused(
  "app_changed",
  "this name now belongs to another app. Check that app before you make it public",
);

// The record as a client may see it: no run intent and no raw switches.
export function shownRecord(record: AppRecord): Omit<
  AppRecord,
  "shouldRun" | "isolated" | "public"
> & {
  public?: true;
  sandboxed?: true;
  ownerHasOsUser?: true;
} {
  const {
    shouldRun: _intent,
    isolated: _isolated,
    public: _public,
    ...shown
  } = record;
  return {
    ...shown,
    ...(record.public === true ? { public: true as const } : {}),
    ...(isIsolated(record) ? { sandboxed: true as const } : {}),
    ...(hasMemberOsUser(record.userId)
      ? { ownerHasOsUser: true as const }
      : {}),
  };
}
