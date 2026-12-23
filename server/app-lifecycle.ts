import type { AppRecord } from "../shared/types.ts";
import { appRegistrationGeneration } from "./app-registry.ts";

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

export function _testResetAppLifecycles(): void {
  active.clear();
  strangers.clear();
}
