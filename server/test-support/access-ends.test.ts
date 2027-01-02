// What an event for the whole office, a member's removal or the sign-out on the
// host leaves of each way into the office: server/access-ends.ts, tried by
// access-ends-rig.ts. The other events: access-ends-rights.test.ts.

import { expect, it } from "bun:test";
import { basename, dirname } from "node:path";
import { ACCESS_ENDS, type AccessEvent, type Fate } from "../access-ends.ts";
import { appRegistry } from "../app-registry.ts";
import { BACKUP_EXCLUSIONS } from "../backup-exclusions.ts";
import { STATE_ROOT } from "../config.ts";
import { lockdownApps } from "../lockdown-apps.ts";
import {
  QUARANTINED_FILES,
  unlockStateMarker,
  writeStateMarker,
} from "../lockdown.ts";
import { applyLockEffects } from "../locked-office.ts";
import { pauseCopiedOffice } from "../office-copy-pause.ts";
import { createCopyScope } from "../office-copy-scope.ts";
import { collectCopySetup } from "../office-copy-setup.ts";
import { lockStopStep } from "../office-lockdown-route.ts";
import { MOVE_STATE_FILE } from "../office-move.ts";
import {
  createMoveScope,
  moveScope,
  ORIGIN_BOUND,
} from "../office-move-scope.ts";
import { endSignInsOfRestoredCopy } from "../restored-copy.ts";
import {
  accessEndsHooks,
  atTheEnd,
  comesBack,
  fateOf,
  members,
  takenBy,
  theTableIsTrue,
  type Office,
  type Trigger,
} from "./access-ends-rig.ts";
import { ok } from "./access-makers.ts";
import { adminSession, api, idOf } from "./company-sign-in-fixture.ts";
import { createFakeAppSupervisor } from "./fake-app-supervisor.ts";
import { moveCode, pairedMove } from "./office-move-calls.ts";
import { backupCopy, restoreFromCopy } from "./restored-copy-fixture.ts";
import { STATE_ENTRIES } from "./state-census.ts";

accessEndsHooks();

const appsOf = (o: Office) => lockdownApps(o.srv.appSupervisor, appRegistry);
const effects = (o: Office) =>
  void applyLockEffects({
    stateRoot: STATE_ROOT,
    home: dirname(STATE_ROOT),
    apps: appsOf(o),
    exportBaseDir: null,
    now: new Date(),
  });
const unlocked = {
  beforeBoot: () => {
    expect(unlockStateMarker(STATE_ROOT, new Date()).removed).toBe(true);
  },
};

async function remove(o: Office, name: string, session: string) {
  const { status } = await api(o.srv, `/api/users/${name}`, {
    method: "DELETE",
    session,
  });
  expect([name, status]).toEqual([name, 204]);
}
async function aBackup() {
  const copy = await backupCopy();
  atTheEnd(copy.remove);
  return copy;
}

const TRIGGERS: Trigger[] = [
  {
    name: "a lock by an owner, whose office stays stopped until the unlock",
    event: "office-locked",
    undone: true,
    moveBy: moveCode,
    fire: async (o, tryNow) => {
      const r = await api(o.srv, "/api/office/lockdown", {
        method: "POST",
        session: o.owner.rawSessionId,
        body: { reason: "a test" },
      });
      expect(r.status).toBe(202);
      await tryNow("request");
      await o.srv.stop();
      await lockStopStep({
        previous: null,
        endLeftovers: async () => 0,
        applyLockEffects: () => effects(o),
      })(0);
      await tryNow("at rest");
      await comesBack(o, unlocked);
    },
  },
  {
    name: "a lock on the host",
    event: "office-locked",
    undone: true,
    moveBy: pairedMove,
    // While it is locked, locked-office.test.ts tries it.
    fire: async (o, tryNow) => {
      const now = new Date();
      writeStateMarker(STATE_ROOT, { reason: "a test", by: "host", now });
      await o.srv.stop();
      effects(o);
      await tryNow("at rest");
      await comesBack(o, unlocked);
    },
  },
  {
    name: "the first start of an office from a backup",
    event: "backup-restored",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      const { root } = await aBackup();
      await o.srv.stop();
      await comesBack(o, {
        // Another machine: it has none of the office's units.
        appSupervisor: createFakeAppSupervisor(),
        beforeBoot: () => {
          restoreFromCopy(root);
          expect(
            endSignInsOfRestoredCopy(STATE_ROOT, new Date()),
          ).not.toBeNull();
        },
      });
    },
  },
  {
    // The pull and the swap: office-copy.test.ts.
    name: "the first start of a new office from a copy of this one",
    event: "office-copied",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      const { root } = await aBackup();
      const setup = collectCopySetup({
        stateRoot: STATE_ROOT,
        madeBy: idOf("Morgan"),
      });
      const taken = takenBy(createCopyScope(root), root);
      await o.srv.stop();
      await comesBack(o, {
        appSupervisor: createFakeAppSupervisor(),
        beforeBoot: () => {
          restoreFromCopy(taken);
          pauseCopiedOffice({ stateRoot: STATE_ROOT, setup, now: new Date() });
        },
      });
    },
  },
  {
    // The pull and the swap: office-move-in.test.ts. The old office answers as a
    // locked one: move-locked-office.test.ts.
    name: "the first start of the new office after a move",
    event: "office-moved",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      await o.srv.stop();
      const home = dirname(STATE_ROOT);
      const scope = createMoveScope({
        home,
        stateRoot: STATE_ROOT,
        codeDir: null,
        backupDir: null,
      });
      const state = basename(STATE_ROOT);
      const taken = takenBy(scope, home, state);
      const appSupervisor = createFakeAppSupervisor();
      // The real one keeps them in files there, this one in memory.
      for (const [app, token] of o.srv.appSupervisor.tokenFiles)
        if (moveScope(scope, `${state}/apps/units/${app}.env`, "file").in)
          appSupervisor.tokenFiles.set(app, token);
      await comesBack(o, {
        appSupervisor,
        beforeBoot: () => restoreFromCopy(taken),
      });
    },
  },
  {
    name: "a removal by an owner, and the restore",
    event: "member-removed",
    undone: true,
    moveBy: moveCode,
    fire: async (o, tryNow) => {
      const gone = members();
      for (const { name } of gone) await remove(o, name, o.owner.rawSessionId);
      await tryNow("removed");
      for (const { id } of gone)
        await ok(
          api(o.srv, `/api/removed-members/${id}/restore`, {
            method: "POST",
            session: o.owner.rawSessionId,
            body: {},
          }),
        );
      o.sessions.Anna = await adminSession(o.srv, "Anna");
    },
  },
  {
    // The member stays away: what moves the clock is tried here, and nobody can
    // make a new one.
    name: "a removal by the member",
    event: "member-removed",
    undone: false,
    moveBy: moveCode,
    anna: "member",
    fire: async (o) => {
      for (const { name } of members()) await remove(o, name, o.sessions[name]);
    },
  },
  {
    name: "a sign-out on the host",
    event: "signed-out-on-host",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      for (const { name } of members()) {
        const res = await fetch("http://localhost/admin/revoke", {
          unix: o.socketPath,
          method: "POST",
          body: JSON.stringify({ name }),
        });
        expect([name, res.status]).toEqual([name, 200]);
        await res.arrayBuffer();
      }
      o.sessions.Anna = await adminSession(o.srv, "Anna");
    },
  },
];

it.each(TRIGGERS.map((t) => [t.name, t] as const))(
  "%s",
  (_name, trigger) => theTableIsTrue(trigger),
  60_000,
);

// ---- The table against the lists ----

// The makers make one of a kind; the state root has a store for each bridge
// and each engine. What the two lists do to a store must agree with the table.
const topOf = (path: string) => path.split("/")[0];
const MOVED_ASIDE = QUARANTINED_FILES.map(topOf);
const LEFT_BY_A_BACKUP = BACKUP_EXCLUSIONS.flatMap((e) =>
  e.archivePatterns("root"),
)
  .filter((pattern) => pattern.startsWith("root/"))
  .map((pattern) => topOf(pattern.slice("root/".length)));
const LISTS = {
  // A lock ends a move by itself (killMoveForLockdown).
  "office-locked": new Set([...MOVED_ASIDE, MOVE_STATE_FILE]),
  "backup-restored": new Set([...MOVED_ASIDE, ...LEFT_BY_A_BACKUP]),
  // The pause deletes the messages for later (office-copy-pause.ts).
  "office-copied": new Set([
    ...MOVED_ASIDE,
    ...LEFT_BY_A_BACKUP,
    "scheduled-messages.json",
  ]),
  // The move's own files, and what belongs to the old address.
  "office-moved": new Set([
    MOVE_STATE_FILE,
    ...ORIGIN_BOUND.map(({ name }) => topOf(name)),
  ]),
} satisfies Partial<Record<AccessEvent, ReadonlySet<string>>>;

it.each(Object.keys(LISTS) as (keyof typeof LISTS)[])(
  "%s: each store of the state root ends or stays as the table says",
  (event) => {
    const wrong: string[] = [];
    let compared = 0;
    for (const [entry, kinds] of Object.entries(STATE_ENTRIES)) {
      // What ends with another store is not a matter of its own file.
      const fates = (kinds ?? []).map((kind): Fate => {
        const fate: Fate = ACCESS_ENDS[kind][event];
        return fate.is === "endsWith" && kinds!.includes(fate.kind)
          ? fateOf(kind, event)
          : fate;
      });
      const listed = LISTS[event].has(entry);
      if (fates.length === 0) continue;
      if (fates.every((f) => f.is === "gone")) {
        compared++;
        if (!listed)
          wrong.push(`${entry}: gone in the table, left by the list`);
      } else if (
        fates.every((f) => (f.is === "held" || f.is === "stays") && !f.needs)
      ) {
        compared++;
        if (listed)
          wrong.push(`${entry}: comes back in the table, ended by the list`);
      }
    }
    expect(wrong).toEqual([]);
    // The rest has a step of an owner's, or a parent.
    expect(compared).toBeGreaterThan(8);
  },
);
