import { describe, it, expect } from "bun:test";
import { reducer, initialState } from "./store.tsx";
import type { AppWire } from "../shared/types.ts";

// --- Apps slice (S3) --------------------------------------------------------
// The Apps tab holds server data that full_state does NOT replay, so two
// invariants matter here: the deltas patch by NAME (an app has no other id),
// and a rehydrate must not silently empty the list - the tab re-fetches on
// hydrationEpoch instead.

function appWire(name: string, over: Partial<AppWire> = {}): AppWire {
  return {
    name,
    hostLabel: name,
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/home/alice/app",
    dataDir: `/state/apps/data/${name}`,
    userId: "u-alice",
    username: "alice",
    createdBy: "Agent1",
    createdAt: 1,
    state: "running",
    restartCount: 0,
    ...over,
  };
}

describe("reducer: apps", () => {
  const seeded = reducer(initialState, {
    type: "apps_loaded",
    apps: [appWire("alpha"), appWire("beta")],
    revision: 0,
  });

  it("apps_loaded REPLACES the slice, so a vanished app does not linger", () => {
    // This is the poll result. A merge would keep showing an app somebody
    // deleted from another tab if its delta was missed.
    const next = reducer(seeded, {
      type: "apps_loaded",
      apps: [appWire("beta", { state: "stopped" })],
      revision: seeded.appsRevision,
    });
    expect(next.apps.map((a) => a.name)).toEqual(["beta"]);
    expect(next.apps[0].state).toBe("stopped");
    expect(next.appsLoaded).toBe(true);
  });

  it("app_upserted REPLACES a known app in place, keyed by name", () => {
    const next = reducer(seeded, {
      type: "app_upserted",
      app: appWire("alpha", { state: "failed", restartCount: 3 }),
    });
    expect(next.apps.map((a) => a.name)).toEqual(["alpha", "beta"]);
    expect(next.apps[0].state).toBe("failed");
    expect(next.apps[0].restartCount).toBe(3);
  });

  it("app_upserted APPENDS an app we have never seen", () => {
    const next = reducer(seeded, {
      type: "app_upserted",
      app: appWire("gamma"),
    });
    expect(next.apps.map((a) => a.name)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("app_deleted drops the app, and a repeat leaves the list alone", () => {
    const gone = reducer(seeded, { type: "app_deleted", name: "alpha" });
    expect(gone.apps.map((a) => a.name)).toEqual(["beta"]);
    // A delta racing the tab's first fetch must not throw or clear the list.
    // The rows are untouched, but the revision still moves: otherwise an
    // in-flight GET that DOES carry that app would be accepted and resurrect
    // it, since the row is missing here, not everywhere.
    const again = reducer(gone, { type: "app_deleted", name: "alpha" });
    expect(again.apps).toBe(gone.apps);
    expect(again.appsRevision).toBe(gone.appsRevision + 1);
  });

  // THE RACE: a list GET is a snapshot of the moment it was issued. If a delta
  // lands while it is in flight, the snapshot is older than what we hold, and
  // applying it would undo the delta - resurrecting a deleted app or reverting
  // a stopped one until the next poll.
  it("refuses a list response that a delta overtook while it was in flight", () => {
    const revisionAtRequest = seeded.appsRevision;
    // The delta wins the race.
    const afterDelta = reducer(seeded, {
      type: "app_deleted",
      name: "alpha",
    });
    expect(afterDelta.apps.map((a) => a.name)).toEqual(["beta"]);
    // The older snapshot - which still lists alpha - now arrives.
    const afterStale = reducer(afterDelta, {
      type: "apps_loaded",
      apps: [appWire("alpha"), appWire("beta")],
      revision: revisionAtRequest,
    });
    expect(afterStale.apps.map((a) => a.name)).toEqual(["beta"]);
    // Still counts as loaded: the fetch succeeded, and pinning the tab to its
    // loading state over a won race would be its own bug.
    expect(afterStale.appsLoaded).toBe(true);
  });

  it("refuses a stale snapshot that would revert an upsert", () => {
    const revisionAtRequest = seeded.appsRevision;
    const afterDelta = reducer(seeded, {
      type: "app_upserted",
      app: appWire("alpha", { state: "stopped" }),
    });
    const afterStale = reducer(afterDelta, {
      type: "apps_loaded",
      apps: [appWire("alpha", { state: "running" }), appWire("beta")],
      revision: revisionAtRequest,
    });
    expect(afterStale.apps.find((a) => a.name === "alpha")!.state).toBe(
      "stopped",
    );
  });

  it("full_state leaves the apps slice untouched", () => {
    // The reconnect trap: full_state does not carry apps, so if it cleared
    // them the tab would go blank on a rehydrate. It re-fetches on
    // hydrationEpoch instead, which this proves is the bumped signal.
    const after = reducer(seeded, {
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [],
      killedAgents: [],
    } as never);
    expect(after.apps.map((a) => a.name)).toEqual(["alpha", "beta"]);
    expect(after.hydrationEpoch).toBe(seeded.hydrationEpoch + 1);
  });
});
