// Public apps (task 505d8d4f): anyone with the address of a public app opens
// it without signing in. This module is the switch and the door.
//
// The door opens only for an app whose record says public, whose record says
// isolated, and whose running process is proved to be in its sandbox. Every
// doubt closes it.

import { isIsolated, type SetIsolatedResult } from "./app-isolation.ts";
import { AppRegistryError, type AppRegistry } from "./app-registry.ts";
import {
  hasMemberOsUser,
  membersOnOsUser,
  memberOsUserState,
} from "./member-os-users.ts";
import { getUserById } from "./users.ts";
import { errMessage } from "../shared/errors.ts";
import type { AppErrorCode } from "../shared/contract-shapes.ts";
import type { AppOsUserReach, AppRecord } from "../shared/types.ts";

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
  // The same proof for an app that runs as its owner's own OS user, with no
  // call that blocks the office thread. null: isolationActive answers at once.
  proveIsolation(app: AppRecord): Promise<boolean> | null;
  // The app may not be public because of who owns it (publicOwnerRefused).
  ownerRefused(app: AppRecord): boolean;
  // A switch runs for the app (app-isolation.ts isolationChanging).
  changing(name: string): boolean;
  switchIsolation(name: string, on: boolean): Promise<SetIsolatedResult>;
  // Ends every open request and socket of a stranger.
  closeStrangers(app: AppRecord): void;
  now(): number;
}

export interface AppPublic {
  // Never waits. For an app that runs as its owner's own OS user, wait for
  // prove() first: with no fresh proof the door is down.
  door(app: AppRecord): PublicDoor;
  // Gets a fresh proof for door(). null: door() can answer now. Never rejects.
  prove(app: AppRecord): Promise<void> | null;
  // A publish or a move of the sandbox has not ended.
  busy(name: string): boolean;
  // The first part of unpublish, in this turn: the door is shut, strangers are
  // cut off and the record says private. null: the app was not public. Throws
  // when the record cannot be written.
  close(name: string): AppRecord | null;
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
  // The last proof of each registration, from when its answer came.
  const proofs = new Map<string, { at: number; ok: boolean }>();
  // The proof that a member's runner works on, one for each registration.
  // forgetProof takes it away, and its answer then counts for nothing.
  const running = new Map<string, Promise<void>>();
  // Registrations that a member made private in this process. It holds the
  // door also when the record could not be written; only a written
  // `public: true` takes it away.
  const closed = new Set<string>();
  // How often each registration was made private, so that a publish that waits
  // for the sandbox sees one that came in between.
  const offs = new Map<string, number>();
  // The names a publish works on, from its first step to its end.
  const publishing = new Set<string>();

  const busy = (name: string) => publishing.has(name) || deps.changing(name);

  function forgetProof(key: string): void {
    proofs.delete(key);
    running.delete(key);
  }

  // Public by its record, for an owner who may have a public app.
  const isOpen = (app: AppRecord, key: string): boolean =>
    app.public === true &&
    isIsolated(app) &&
    !closed.has(key) &&
    !deps.ownerRefused(app);

  function logUnproved(app: AppRecord, error: unknown): false {
    console.error(
      `[app-public] "${app.name}": the sandbox could not be checked: ${errMessage(error)}`,
    );
    return false;
  }

  // The proof through the runner of the app's owner: the one that is under way,
  // or a new one. null: the app is the office's.
  function startProof(app: AppRecord, key: string): Promise<void> | null {
    const known = running.get(key);
    if (known) return known;
    const asked = deps.proveIsolation(app);
    if (asked === null) return null;
    const proof = asked
      .catch((error: unknown) => logUnproved(app, error))
      .then((ok) => {
        if (running.get(key) !== proof) return;
        running.delete(key);
        proofs.set(key, { at: deps.now(), ok });
      });
    running.set(key, proof);
    return proof;
  }

  // The held answer while it is fresh.
  function freshProof(key: string): boolean | undefined {
    const now = deps.now();
    for (const [other, proof] of proofs)
      if (now < proof.at || now - proof.at >= DOOR_PROOF_MS)
        proofs.delete(other);
    return proofs.get(key)?.ok;
  }

  function proved(app: AppRecord, key: string): boolean {
    const known = freshProof(key);
    if (known !== undefined) return known;
    if (startProof(app, key) !== null) return false;
    let ok = false;
    try {
      ok = deps.isolationActive(app.name);
    } catch (error) {
      logUnproved(app, error);
    }
    proofs.set(key, { at: deps.now(), ok });
    return ok;
  }

  function door(app: AppRecord): PublicDoor {
    const key = deps.registrationKey(app);
    if (!isOpen(app, key)) return "closed";
    return proved(app, key) ? "open" : "down";
  }

  function prove(app: AppRecord): Promise<void> | null {
    const key = deps.registrationKey(app);
    if (!isOpen(app, key) || freshProof(key) !== undefined) return null;
    return startProof(app, key);
  }

  function refusal(app: AppRecord): Refused | null {
    if (deps.ownerRefused(app)) return STAYS_PRIVATE;
    if (busy(app.name))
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
    // Before the answer below: a record can still say public when its owner
    // became a member.
    if (deps.ownerRefused(before)) return STAYS_PRIVATE;
    const key = deps.registrationKey(before);
    if (before.public === true && isIsolated(before) && !closed.has(key))
      return { ok: true, app: before };
    const refusedNow = refusal(before);
    if (refusedNow) return refusedNow;
    publishing.add(name);
    try {
      return await moveAndOpen(before, key, stillAllowed);
    } finally {
      publishing.delete(name);
    }
  }

  async function moveAndOpen(
    before: AppRecord,
    key: string,
    stillAllowed: () => boolean,
  ): Promise<SetPublicResult> {
    const { name, createdAt } = before;
    const offsBefore = offs.get(key) ?? 0;
    const wasIsolated = isIsolated(before);
    // Only an app that this call moved in goes out again.
    const undo = async (): Promise<void> => {
      if (!wasIsolated) await deps.switchIsolation(name, false);
    };
    const moved = await deps.switchIsolation(name, true);
    if (moved.ok) {
      // A proof from before the move is of another process.
      forgetProof(key);
      await startProof(moved.app, key);
    }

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
    if (deps.ownerRefused(app)) {
      if (isIsolated(app)) await deps.switchIsolation(name, false);
      return STAYS_PRIVATE;
    }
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

  // The door is shut and strangers are cut off, whatever the record says. Then
  // the record says private; throws when that cannot be written.
  function shut(app: AppRecord): AppRecord | null {
    const key = deps.registrationKey(app);
    offs.set(key, (offs.get(key) ?? 0) + 1);
    closed.add(key);
    forgetProof(key);
    deps.closeStrangers(app);
    return app.public === undefined
      ? app
      : registry.update(app.name, { public: false });
  }

  function close(name: string): AppRecord | null {
    const app = registry.get(name);
    return app?.public === undefined ? null : shut(app);
  }

  async function unpublish(
    name: string,
    onClosed?: (app: AppRecord) => void,
  ): Promise<SetPublicResult> {
    const before = registry.get(name);
    if (!before) return NO_APP;
    let app: AppRecord;
    try {
      const stored = shut(before);
      if (!stored) return NO_APP;
      app = stored;
    } catch (error) {
      // A record that says public must not leave its sandbox.
      return refused(
        error instanceof AppRegistryError ? error.code : "persist_failed",
        `the app is private now, but Isomux could not save that: ${errMessage(error)}. After the next office restart it is public again, so make it private again before that`,
      );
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

  return { door, prove, busy, close, refusal, publish, unpublish };
}

// The app of a member with their own OS user stays private, unless the member is
// an office owner. An owner with no OS user is not judged here.
export function publicOwnerRefused(userId: string | null): boolean {
  return hasMemberOsUser(userId) && getUserById(userId)?.role !== "owner";
}

// What a break-out from the sandbox reaches, for an owner with their own OS
// user; undefined for any other.
export function osUserReach(userId: string | null): AppOsUserReach | undefined {
  const state = memberOsUserState(userId);
  if (state.kind === "none") return undefined;
  if (state.kind === "broken") return "own";
  if (state.rootCapable) return "root";
  return membersOnOsUser(state.osUser.name, userId!).length > 0
    ? "shared"
    : "own";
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

const STAYS_PRIVATE = refused(
  "stays_private",
  "the app's owner has their own OS user on this server and is not an office owner, so the app cannot be public",
);

// The record as a client may see it: no run intent, no note of a move and no raw switches. What
// only an office owner may see is added by forOfficeOwner.
export function shownRecord(record: AppRecord): Omit<
  AppRecord,
  "shouldRun" | "ranBeforeMove" | "isolated" | "public"
> & {
  public?: true;
  sandboxed?: true;
  staysPrivate?: true;
} {
  const {
    shouldRun: _intent,
    ranBeforeMove: _ran,
    isolated: _isolated,
    public: _public,
    ...shown
  } = record;
  return {
    ...shown,
    ...(record.public === true ? { public: true as const } : {}),
    ...(isIsolated(record) ? { sandboxed: true as const } : {}),
    ...(publicOwnerRefused(record.userId)
      ? { staysPrivate: true as const }
      : {}),
  };
}

// The app as an office owner sees it. A member must not learn from it who
// shares an OS user.
export function forOfficeOwner<T extends Pick<AppRecord, "userId">>(
  app: T,
): T & { osUser?: AppOsUserReach } {
  const osUser = osUserReach(app.userId);
  return osUser ? { ...app, osUser } : app;
}
