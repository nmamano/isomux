import type { AppRecord } from "../shared/types.ts";
import { appRegistrationGeneration } from "./app-registry.ts";
import type { AppRegistry } from "./app-registry.ts";

type End = () => void;
type Watched = Map<string, Set<End>>;
// Every route of an app, and those of people who are not signed in.
const active: Watched = new Map();
const strangers: Watched = new Map();

export function appRegistrationKey(app: AppRecord): string {
  return JSON.stringify([
    app.hostLabel,
    app.hostGen,
    appRegistrationGeneration(app),
  ]);
}

function watch(watched: Watched, app: AppRecord, end: End): () => void {
  const key = appRegistrationKey(app);
  let set = watched.get(key);
  if (!set) {
    set = new Set();
    watched.set(key, set);
  }
  set.add(end);
  let watching = true;
  return () => {
    if (!watching) return;
    watching = false;
    set.delete(end);
    if (set.size === 0 && watched.get(key) === set) watched.delete(key);
  };
}

function endAll(watched: Watched, app: AppRecord): void {
  const key = appRegistrationKey(app);
  const set = watched.get(key);
  watched.delete(key);
  if (!set) return;
  for (const end of set) {
    try {
      end();
    } catch {}
  }
  set.clear();
}

/**
 * Register before an HTTP connection or WebSocket dial starts. Synchronous by
 * construction: the delete path must not free a name across an await.
 */
export function watchAppRetirement(app: AppRecord, retire: End): () => void {
  return watch(active, app, retire);
}

/** Abort every old route before its name and port can be reused. */
export function retireAppRegistration(app: AppRecord): void {
  endAll(active, app);
}

/**
 * As watchAppRetirement, for one open request or socket of a person who is not
 * signed in: register in the synchronous turn in which the door
 * (app-public.ts) said open.
 */
export function watchStrangers(app: AppRecord, close: End): () => void {
  return watch(strangers, app, close);
}

/** The app was made private: end what strangers have open. */
export function closeStrangers(app: AppRecord): void {
  endAll(strangers, app);
}

// How often every open connection is asked again, with no event to prompt it:
// a session that only expires tells nobody.
//
// A timer and not a check per message or chunk: that would never ask on a quiet
// connection, and would ask thousands of times a second on a busy one.
export const APP_ACCESS_RECHECK_MS = 30_000;

/** The live app records of one recheck: each registry is read once for it. */
export type AppLister = (registry: AppRegistry) => readonly AppRecord[];
type Recheck = (list: AppLister) => void;

const open = new Set<Recheck>();
let recheckMs = APP_ACCESS_RECHECK_MS;
let timer: ReturnType<typeof setInterval> | null = null;

/** The records, or none when the registry cannot be read: then no one is let on. */
export function listLiveApps(registry: AppRegistry): readonly AppRecord[] {
  try {
    return registry.list();
  } catch (err) {
    console.error("[app-lifecycle] app registry unreadable:", err);
    return [];
  }
}

/** The live record of the registration that `app` is a record of, or null. */
export function liveRegistration(
  apps: readonly AppRecord[],
  app: AppRecord,
): AppRecord | null {
  const key = appRegistrationKey(app);
  return (
    apps.find(
      (one) =>
        one.createdAt === app.createdAt && appRegistrationKey(one) === key,
    ) ?? null
  );
}

/**
 * One open connection of a person to an app, HTTP or WebSocket. `recheck` asks
 * whether that person may still use the app, and ends the connection if not. It
 * can run inside another recheck: a session found expired announces itself.
 */
export function watchAppAccess(recheck: Recheck): () => void {
  open.add(recheck);
  if (timer === null) {
    timer = setInterval(recheckOpenAppConnections, recheckMs);
    timer.unref();
  }
  return () => {
    if (!open.delete(recheck) || open.size > 0) return;
    stopTimer();
  };
}

function stopTimer(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
}

/** Somebody may have lost access to an app: ask every open connection. */
export function recheckOpenAppConnections(): void {
  const read = new Map<AppRegistry, readonly AppRecord[]>();
  const list: AppLister = (registry) => {
    let apps = read.get(registry);
    if (!apps) {
      apps = listLiveApps(registry);
      read.set(registry, apps);
    }
    return apps;
  };
  for (const recheck of open) {
    try {
      recheck(list);
    } catch (err) {
      console.error("[app-lifecycle] an access recheck failed:", err);
    }
  }
}

/** Tests: the timer's period, from its next start (the first open connection). */
export function _testSetAppAccessRecheckMs(ms: number | null): void {
  recheckMs = ms ?? APP_ACCESS_RECHECK_MS;
}

export function _testResetAppLifecycles(): void {
  active.clear();
  strangers.clear();
  open.clear();
  stopTimer();
  recheckMs = APP_ACCESS_RECHECK_MS;
}
