// Row 10, who sees what (task 00d83732 slice 20): schedule.see ("see",
// "manage"), webhook.see, task.see and app.see ("see", "owner"). Cedar
// decides on finite yes/no facts; no shadow (the PM's standing ruling for
// finite facts), so these grids are the check. The oracle is the TS as it
// decided before the switch, frozen in
// server/test-support/visibility-frozen.ts. No answer changes. The office
// grid is server/test-support/visibility-office.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  appVisibleTo,
  type AppViewerFacts,
  type AppVisibilityFacts,
} from "../app-visibility.ts";
import {
  cronjobManageFor,
  cronjobViewerForIdentity,
  cronjobVisibleTo,
  projectCronjob,
  type CronjobViewer,
  type CronjobVisibilityFacts,
} from "../cronjob-visibility.ts";
import type { Capability, Identity } from "../identity/index.ts";
import { taskVisibleTo, type TaskViewer } from "../task-visibility.ts";
import {
  webhookViewerForIdentity,
  webhookVisibleTo,
  type WebhookViewer,
  type WebhookVisibilityFacts,
} from "../webhook-visibility.ts";
import type { Cronjob } from "../../shared/types.ts";
import {
  frozenAppOwnerForm,
  frozenAppVisibleTo,
  frozenCronjobManageFor,
  frozenCronjobVisibleTo,
  frozenTaskVisibleTo,
  frozenWebhookVisibleTo,
} from "../test-support/visibility-frozen.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import { appListForm, type VisibilityMemo } from "./visibility.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

afterEach(() => {
  restorePlantedPolicies();
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

type SeeAction = "schedule.see" | "webhook.see" | "task.see" | "app.see";
const ACTIONS: SeeAction[] = [
  "schedule.see",
  "webhook.see",
  "task.see",
  "app.see",
];

// One request's facts, flat: the principal and resource flags by name.
type Flags = Record<string, boolean | string>;

// A request's flags as one stable string (names sorted).
function keyOf(req: PolicyRequest): string {
  const sorted = (o: object) =>
    Object.entries(o)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(",");
  return `${req.action}|${sorted(req.principal)}|${sorted(req.resource)}`;
}

function outcome(req: PolicyRequest): "allow" | "deny" | "invalid" {
  const d = decide(req);
  if (d.allow) return "allow";
  return d.code === POLICY_FACTS_INVALID ? "invalid" : "deny";
}

// Counts the decisions of one action while fn runs, and the requests.
function decisions<T>(
  action: SeeAction,
  fn: () => T,
): { value: T; requests: PolicyRequest[] } {
  const requests: PolicyRequest[] = [];
  const off = onDecision((r) => {
    if (r.action === action) requests.push(r);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

// ------------------------------------------------- the facts, restated

interface Spec {
  action: SeeAction;
  principal: string[];
  resource: string[];
  uses: string[] | null;
  // The facts the loader can give (round 2 of the design): a builder
  // invariant, a definition or the read order.
  valid(f: Flags): boolean;
  // The old TS rule (visibility-frozen.ts) restated on the facts.
  old(f: Flags): boolean;
}

const b = (f: Flags, k: string) => f[k] === true;

const SCHEDULE: Spec = {
  action: "schedule.see",
  principal: [
    "hasUser",
    "officeOwner",
    "canRead",
    "canManage",
    "ownOnly",
    "ownNeedsRoom",
  ],
  resource: ["makerIsViewer", "makerAgentIsOwn", "liveRoom", "roomAccess"],
  uses: ["see", "manage"],
  valid: (f) =>
    (f.use === "see" || f.use === "manage") &&
    (!b(f, "officeOwner") || b(f, "hasUser")) &&
    (!b(f, "makerIsViewer") || b(f, "hasUser")) &&
    (!b(f, "makerAgentIsOwn") || b(f, "ownOnly")) &&
    (!b(f, "ownOnly") || (!b(f, "officeOwner") && !b(f, "canManage"))) &&
    (!b(f, "roomAccess") ||
      (b(f, "liveRoom") &&
        (b(f, "ownOnly")
          ? b(f, "makerAgentIsOwn") &&
            b(f, "makerIsViewer") &&
            b(f, "ownNeedsRoom")
          : b(f, "canRead") &&
            !b(f, "officeOwner") &&
            (!b(f, "makerIsViewer") || b(f, "ownNeedsRoom"))))),
  old: (f) => {
    const roomOk =
      !b(f, "ownNeedsRoom") || (b(f, "liveRoom") && b(f, "roomAccess"));
    if (b(f, "ownOnly"))
      return b(f, "makerAgentIsOwn") && b(f, "makerIsViewer") && roomOk;
    const makerOrOwner =
      b(f, "officeOwner") || (b(f, "makerIsViewer") && roomOk);
    if (f.use === "manage")
      return b(f, "canRead") && b(f, "canManage") && makerOrOwner;
    return (
      b(f, "canRead") &&
      (makerOrOwner || (b(f, "liveRoom") && b(f, "roomAccess")))
    );
  },
};

const WEBHOOK: Spec = {
  action: "webhook.see",
  principal: ["hasUser", "participates", "officeWide", "ownNeedsRoom"],
  resource: ["ownerIsViewer", "liveRoom", "roomAccess"],
  uses: null,
  valid: (f) =>
    (!b(f, "officeWide") ||
      (b(f, "participates") && b(f, "hasUser") && !b(f, "ownNeedsRoom"))) &&
    (!b(f, "ownerIsViewer") || b(f, "hasUser")) &&
    (!b(f, "roomAccess") ||
      (b(f, "participates") &&
        !b(f, "officeWide") &&
        b(f, "liveRoom") &&
        (!b(f, "ownerIsViewer") || b(f, "ownNeedsRoom")))),
  old: (f) => {
    if (!b(f, "participates")) return false;
    if (b(f, "officeWide")) return true;
    const room = b(f, "liveRoom") && b(f, "roomAccess");
    return (b(f, "ownerIsViewer") && (!b(f, "ownNeedsRoom") || room)) || room;
  },
};

const TASK: Spec = {
  action: "task.see",
  principal: ["seesClosedRooms"],
  resource: ["global", "accessible", "live"],
  uses: null,
  valid: (f) => !b(f, "global") || (!b(f, "accessible") && !b(f, "live")),
  old: (f) =>
    b(f, "global") ||
    b(f, "accessible") ||
    (b(f, "seesClosedRooms") && !b(f, "live")),
};

const APP: Spec = {
  action: "app.see",
  principal: ["hasUser", "officeOwner", "ownNeedsRoom"],
  resource: [
    "ownerIsViewer",
    "hasCreator",
    "creatorLive",
    "creatorRoomSet",
    "creatorRoomAccess",
  ],
  uses: ["see", "owner"],
  valid: (f) =>
    (f.use === "see" || f.use === "owner") &&
    (b(f, "hasUser") || (!b(f, "officeOwner") && !b(f, "ownerIsViewer"))) &&
    (!b(f, "officeOwner") || !b(f, "ownNeedsRoom")) &&
    b(f, "creatorRoomSet") === b(f, "creatorLive") &&
    (!b(f, "creatorLive") || b(f, "hasCreator")) &&
    (!b(f, "creatorRoomAccess") ||
      (b(f, "creatorRoomSet") &&
        b(f, "hasUser") &&
        !b(f, "officeOwner") &&
        (!b(f, "ownerIsViewer") || b(f, "ownNeedsRoom")))),
  old: (f) => {
    if (f.use === "owner") return b(f, "officeOwner") || b(f, "ownerIsViewer");
    if (b(f, "officeOwner")) return true;
    if (
      b(f, "ownerIsViewer") &&
      (!b(f, "ownNeedsRoom") || b(f, "creatorRoomAccess"))
    )
      return true;
    return (
      b(f, "hasUser") &&
      b(f, "hasCreator") &&
      b(f, "creatorLive") &&
      b(f, "creatorRoomSet") &&
      b(f, "creatorRoomAccess")
    );
  },
};

const SPECS = [SCHEDULE, WEBHOOK, TASK, APP];

function requestOf(spec: Spec, f: Flags): PolicyRequest {
  const principal = Object.fromEntries(spec.principal.map((k) => [k, f[k]]));
  const resource = Object.fromEntries(
    [...(spec.uses ? ["use"] : []), ...spec.resource].map((k) => [k, f[k]]),
  );
  return {
    action: spec.action,
    principal,
    resource,
    context: {},
  } as unknown as PolicyRequest;
}

// Every combination of the flags, with each use and one use that does not
// exist.
function* everyFacts(spec: Spec): Generator<Flags> {
  const keys = [...spec.principal, ...spec.resource];
  const uses = spec.uses ? [...spec.uses, "other"] : [null];
  for (const use of uses)
    for (let bits = 0; bits < 1 << keys.length; bits++) {
      const f: Flags = use === null ? {} : { use };
      keys.forEach((k, i) => (f[k] = (bits & (1 << i)) !== 0));
      yield f;
    }
}

describe("row 10: the Cedar rules on every combination of facts", () => {
  // MUTANT: any term of a permit or of a *-see-facts-invalid forbid (dies
  // on its cells).
  test.each(SPECS.map((s) => [s.action, s] as const))(
    "%s: valid facts answer as the old TS rule, every other combination is policy_facts_invalid",
    (_name, spec) => {
      const wrong: string[] = [];
      const seen = new Set<string>();
      for (const f of everyFacts(spec)) {
        const got = outcome(requestOf(spec, f));
        const want = !spec.valid(f)
          ? "invalid"
          : spec.old(f)
            ? "allow"
            : "deny";
        if (got !== want)
          wrong.push(`${JSON.stringify(f)}: ${got}, want ${want}`);
        seen.add(`${String(f.use)} ${want}`);
      }
      expect(wrong.slice(0, 20)).toEqual([]);
      // The grid's own coverage: each use both admits and refuses.
      for (const use of spec.uses ?? ["undefined"])
        expect([
          use,
          seen.has(`${use} allow`),
          seen.has(`${use} deny`),
        ]).toEqual([use, true, true]);
      takePolicyEvents();
    },
  );
});

// --------------------------------------------- the synthetic viewer grids

const U1 = "u1";
const U2 = "u2";
const A1 = "a1";
const A2 = "a2";
const ROOM = "r1";

// A room answer that counts its reads.
function roomAnswer(answer: boolean, reads: { n: number }) {
  return (roomId: string) => {
    reads.n++;
    expect(roomId).toBe(ROOM);
    return answer;
  };
}

// The schedule viewers a builder can give: an office owner has a user, and
// an own-only viewer (cronOwnOnly: an agent without cron:manage) is no
// office owner and does not manage. room: the room answer, per viewer.
function scheduleViewers(reads: { n: number }): [string, CronjobViewer][] {
  const out: [string, CronjobViewer][] = [];
  for (const userId of [null, U1, U2])
    for (const isOfficeOwner of [false, true])
      for (const canRead of [false, true])
        for (const canManage of [false, true])
          for (const ownNeedsRoom of [undefined, true])
            for (const ownAgentId of [undefined, null, A1])
              for (const room of [false, true]) {
                if (isOfficeOwner && userId === null) continue;
                if (ownAgentId && (isOfficeOwner || canManage)) continue;
                const v: CronjobViewer = {
                  userId,
                  isOfficeOwner,
                  canRead,
                  canManage,
                  hasRoomAccess: roomAnswer(room, reads),
                  ...(ownNeedsRoom ? { ownNeedsRoom } : {}),
                  ...(ownAgentId !== undefined ? { ownAgentId } : {}),
                };
                out.push([JSON.stringify({ ...v, room }), v]);
              }
  return out;
}

function scheduleItems(): CronjobVisibilityFacts[] {
  const out: CronjobVisibilityFacts[] = [];
  for (const makerUserId of [null, U1, U2])
    for (const makerAgentId of [undefined, null, A1, A2])
      for (const liveRoomId of [null, ROOM])
        out.push({
          makerUserId,
          liveRoomId,
          ...(makerAgentId !== undefined ? { makerAgentId } : {}),
        });
  return out;
}

function webhookViewers(reads: { n: number }): [string, WebhookViewer][] {
  const out: [string, WebhookViewer][] = [];
  for (const userId of [null, U1, U2])
    for (const participates of [false, true])
      for (const officeWide of [false, true])
        for (const ownNeedsRoom of [undefined, true])
          for (const room of [false, true]) {
            if (officeWide && (!participates || !userId || ownNeedsRoom))
              continue;
            const v: WebhookViewer = {
              userId,
              participates,
              officeWide,
              hasRoomAccess: roomAnswer(room, reads),
              ...(ownNeedsRoom ? { ownNeedsRoom } : {}),
            };
            out.push([JSON.stringify({ ...v, room }), v]);
          }
  return out;
}

function webhookItems(): WebhookVisibilityFacts[] {
  return [U1, U2].flatMap((ownerUserId) =>
    [null, ROOM].map((liveRoomId) => ({ ownerUserId, liveRoomId })),
  );
}

// Live rooms: the lobby and r1; rc is closed.
const LIVE = new Set(["lobby", ROOM]);
function taskViewers(): [string, TaskViewer][] {
  const out: [string, TaskViewer][] = [];
  for (const accessible of [[], [ROOM], ["rc"], [ROOM, "rc"], ["lobby"]])
    for (const seesClosedRooms of [false, true])
      out.push([
        JSON.stringify({ accessible, seesClosedRooms }),
        {
          accessibleRoomIds: new Set(accessible),
          liveRoomIds: LIVE,
          seesClosedRooms,
        },
      ]);
  return out;
}
const TASK_ROOMS = [undefined, "", ROOM, "rc", "lobby", "gone"];

// The app viewers a builder can give: an office owner has a user and no
// room limit. The creator room answer is looked up per app, as
// appViewerFacts does: false with no user or no creator room, else the
// room answer.
function appViewers(): [string, (app: AppVisibilityFacts) => AppViewerFacts][] {
  const out: [string, (app: AppVisibilityFacts) => AppViewerFacts][] = [];
  for (const userId of [null, U1, U2])
    for (const isOfficeOwner of [false, true])
      for (const ownNeedsRoom of [undefined, true])
        for (const room of [false, true]) {
          if (isOfficeOwner && (userId === null || ownNeedsRoom)) continue;
          out.push([
            JSON.stringify({ userId, isOfficeOwner, ownNeedsRoom, room }),
            (app) => ({
              userId,
              isOfficeOwner,
              hasCreatorRoomAccess:
                userId !== null && app.creatorRoomId !== undefined && room,
              ...(ownNeedsRoom ? { ownNeedsRoom } : {}),
            }),
          ]);
        }
  return out;
}

// The apps appVisibilityFacts gives: the creator's room exactly when the
// creator is live, and a live creator exists.
function appItems(): AppVisibilityFacts[] {
  const out: AppVisibilityFacts[] = [];
  for (const ownerUserId of [null, U1, U2]) {
    out.push({ ownerUserId, creatorLive: false });
    out.push({ ownerUserId, createdByAgentId: A1, creatorLive: false });
    out.push({
      ownerUserId,
      createdByAgentId: A1,
      creatorLive: true,
      creatorRoomId: ROOM,
    });
  }
  return out;
}

const JOB = { id: "job" } as unknown as Cronjob;

// The valid combinations the grids must reach, so valid() is no looser
// than the loader. decided: whether a site decides that cell at all (app
// "owner" is decided only where "see" allowed).
function validKeys(
  spec: Spec,
  decided: (f: Flags) => boolean = () => true,
): Set<string> {
  const out = new Set<string>();
  for (const f of everyFacts(spec))
    if (spec.valid(f) && decided(f)) out.add(keyOf(requestOf(spec, f)));
  return out;
}

describe("row 10: the loaders and their decisions against the frozen TS", () => {
  // MUTANT: a loader flag read wrong (makerIsViewer without its null
  // guards, makerAgentIsOwn without ownOnly, ownerIsViewer on a null
  // user, a global task's membership, creatorRoomSet from creatorLive)
  // dies on its cells; "manage" decided when "see" refused, or not
  // decided after it (dies on the decision count).
  test("schedule.see: cronjobVisibleTo, cronjobManageFor and projectCronjob answer as the frozen rule, through one decision each", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const reads = { n: 0 };
    for (const [name, viewer] of scheduleViewers(reads))
      for (const facts of scheduleItems()) {
        const cell = `${name} ${JSON.stringify(facts)}`;
        const see = frozenCronjobVisibleTo(facts, viewer);
        const manage = frozenCronjobManageFor(facts, viewer);
        const v = decisions("schedule.see", () =>
          cronjobVisibleTo(facts, viewer),
        );
        const m = decisions("schedule.see", () =>
          cronjobManageFor(facts, viewer),
        );
        const p = decisions("schedule.see", () =>
          projectCronjob(JOB, facts, viewer),
        );
        for (const r of [...v.requests, ...m.requests, ...p.requests])
          reached.add(keyOf(r));
        if (v.value !== see) wrong.push(`see ${cell}: ${v.value}`);
        if (m.value !== manage) wrong.push(`manage ${cell}: ${m.value}`);
        const proj = p.value === null ? null : p.value.canManage;
        if (proj !== (see ? manage : null))
          wrong.push(`project ${cell}: ${proj}`);
        if (v.requests.length !== 1 || m.requests.length !== 1)
          wrong.push(
            `${cell}: ${v.requests.length}+${m.requests.length} decisions`,
          );
        if (p.requests.length !== (see ? 2 : 1))
          wrong.push(`project ${cell}: ${p.requests.length} decisions`);
      }
    expect(wrong.slice(0, 20)).toEqual([]);
    expect([...validKeys(SCHEDULE)].filter((k) => !reached.has(k))).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("webhook.see: webhookVisibleTo answers as the frozen rule, through one decision", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const reads = { n: 0 };
    for (const [name, viewer] of webhookViewers(reads))
      for (const facts of webhookItems()) {
        const want = frozenWebhookVisibleTo(facts, viewer);
        const got = decisions("webhook.see", () =>
          webhookVisibleTo(facts, viewer),
        );
        for (const r of got.requests) reached.add(keyOf(r));
        if (got.value !== want)
          wrong.push(`${name} ${JSON.stringify(facts)}: ${got.value}`);
        if (got.requests.length !== 1)
          wrong.push(`${name}: ${got.requests.length} decisions`);
      }
    expect(wrong.slice(0, 20)).toEqual([]);
    expect([...validKeys(WEBHOOK)].filter((k) => !reached.has(k))).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The kept quirk (D1): a member whose set still names a closed room sees
  // its tasks.
  test("task.see: taskVisibleTo answers as the frozen rule, the stale grant included, through one decision", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const [name, viewer] of taskViewers())
      for (const roomId of TASK_ROOMS) {
        const want = frozenTaskVisibleTo(roomId, viewer);
        const got = decisions("task.see", () => taskVisibleTo(roomId, viewer));
        for (const r of got.requests) reached.add(keyOf(r));
        if (got.value !== want)
          wrong.push(`${name} ${String(roomId)}: ${got.value}`);
        if (got.requests.length !== 1)
          wrong.push(`${name}: ${got.requests.length} decisions`);
      }
    expect(wrong).toEqual([]);
    expect([...validKeys(TASK)].filter((k) => !reached.has(k))).toEqual([]);
    // The enabling condition: the stale-grant cell is in the grid and is
    // visible to a viewer who does not see closed rooms.
    const stale: TaskViewer = {
      accessibleRoomIds: new Set(["rc"]),
      liveRoomIds: LIVE,
      seesClosedRooms: false,
    };
    expect(frozenTaskVisibleTo("rc", stale)).toBe(true);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("app.see: appVisibleTo and appListForm answer as the frozen rule and form, through one decision per use", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const [name, viewerFor] of appViewers())
      for (const app of appItems()) {
        const viewer = viewerFor(app);
        const cell = `${name} ${JSON.stringify(app)}`;
        const see = frozenAppVisibleTo(app, viewer);
        const wantForm = !see
          ? null
          : frozenAppOwnerForm(app.ownerUserId, viewer)
            ? "owner"
            : "viewer";
        const v = decisions("app.see", () => appVisibleTo(app, viewer));
        const f = decisions("app.see", () => appListForm(app, viewer));
        for (const r of [...v.requests, ...f.requests]) reached.add(keyOf(r));
        if (v.value !== see) wrong.push(`see ${cell}: ${v.value}`);
        if (f.value !== wantForm) wrong.push(`form ${cell}: ${f.value}`);
        if (v.requests.length !== 1)
          wrong.push(`see ${cell}: ${v.requests.length} decisions`);
        if (f.requests.length !== (see ? 2 : 1))
          wrong.push(`form ${cell}: ${f.requests.length} decisions`);
      }
    expect(wrong.slice(0, 20)).toEqual([]);
    const decided = (f: Flags) =>
      f.use !== "owner" || APP.old({ ...f, use: "see" });
    expect([...validKeys(APP, decided)].filter((k) => !reached.has(k))).toEqual(
      [],
    );
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------ the read order

describe("row 10: the room answer is read once, and only when the answer needs it", () => {
  // Whether the frozen answer turns on the room answer: the same viewer
  // with a room answer of yes and of no.
  const turnsOn = <V extends { hasRoomAccess(id: string): boolean }>(
    v: V,
    rule: (v: V) => boolean,
  ) =>
    rule({ ...v, hasRoomAccess: () => true }) !==
    rule({ ...v, hasRoomAccess: () => false });

  // MUTANT: the room answer read first (eagerly), read twice (once per
  // arm), read in a closed room, or read for "manage" again after "see"
  // (dies on the counts).
  test("schedule.see: projectCronjob and cronjobVisibleTo read the room answer only when the answer turns on it", () => {
    const wrong: string[] = [];
    let dependent = 0;
    for (const [name, viewer] of scheduleViewers({ n: 0 }))
      for (const facts of scheduleItems()) {
        const want = turnsOn(viewer, (v) => frozenCronjobVisibleTo(facts, v))
          ? 1
          : 0;
        dependent += want;
        for (const [label, run] of [
          ["see", (v: CronjobViewer) => cronjobVisibleTo(facts, v)],
          ["project", (v: CronjobViewer) => projectCronjob(JOB, facts, v)],
        ] as const) {
          const reads = { n: 0 };
          const counted = {
            ...viewer,
            hasRoomAccess: roomAnswer(viewer.hasRoomAccess(ROOM), reads),
          };
          run(counted);
          if (reads.n !== want)
            wrong.push(`${label} ${name} ${JSON.stringify(facts)}: ${reads.n}`);
        }
      }
    expect(wrong.slice(0, 20)).toEqual([]);
    // The enabling condition: some cells turn on the room answer.
    expect(dependent).toBeGreaterThan(0);
  });

  test("webhook.see: webhookVisibleTo reads the room answer only when the answer turns on it", () => {
    const wrong: string[] = [];
    let dependent = 0;
    for (const [name, viewer] of webhookViewers({ n: 0 }))
      for (const facts of webhookItems()) {
        const want = turnsOn(viewer, (v) => frozenWebhookVisibleTo(facts, v))
          ? 1
          : 0;
        dependent += want;
        const reads = { n: 0 };
        webhookVisibleTo(facts, {
          ...viewer,
          hasRoomAccess: roomAnswer(viewer.hasRoomAccess(ROOM), reads),
        });
        if (reads.n !== want)
          wrong.push(`${name} ${JSON.stringify(facts)}: ${reads.n}`);
      }
    expect(wrong).toEqual([]);
    expect(dependent).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------- the memo

describe("row 10: one memo per pass", () => {
  // A pass decides each distinct request once, and the memo's answers are
  // the answers without it.
  // MUTANT: the memo key without the use (dies: canManage or the form is
  // the "see" answer); the memo not read (dies: a request decided twice).
  test("a pass over every item and viewer decides each distinct request once, with the answers of no memo", () => {
    const wrong: string[] = [];
    const sched = decisions("schedule.see", () => {
      const memo: VisibilityMemo = new Map();
      for (const [name, viewer] of scheduleViewers({ n: 0 }))
        for (const facts of scheduleItems()) {
          const got = projectCronjob(JOB, facts, viewer, memo);
          const want = frozenCronjobVisibleTo(facts, viewer)
            ? frozenCronjobManageFor(facts, viewer)
            : null;
          if ((got === null ? null : got.canManage) !== want)
            wrong.push(`schedule ${name} ${JSON.stringify(facts)}`);
        }
    });
    const hooks = decisions("webhook.see", () => {
      const memo: VisibilityMemo = new Map();
      for (const [name, viewer] of webhookViewers({ n: 0 }))
        for (const facts of webhookItems())
          if (
            webhookVisibleTo(facts, viewer, memo) !==
            frozenWebhookVisibleTo(facts, viewer)
          )
            wrong.push(`webhook ${name} ${JSON.stringify(facts)}`);
    });
    const tasks = decisions("task.see", () => {
      const memo: VisibilityMemo = new Map();
      for (const [name, viewer] of taskViewers())
        for (const roomId of TASK_ROOMS)
          if (
            taskVisibleTo(roomId, viewer, memo) !==
            frozenTaskVisibleTo(roomId, viewer)
          )
            wrong.push(`task ${name} ${String(roomId)}`);
    });
    const apps = decisions("app.see", () => {
      const memo: VisibilityMemo = new Map();
      for (const [name, viewerFor] of appViewers())
        for (const app of appItems()) {
          const viewer = viewerFor(app);
          const see = frozenAppVisibleTo(app, viewer);
          const want = !see
            ? null
            : frozenAppOwnerForm(app.ownerUserId, viewer)
              ? "owner"
              : "viewer";
          if (appListForm(app, viewer, memo) !== want)
            wrong.push(`app ${name} ${JSON.stringify(app)}`);
        }
    });
    expect(wrong.slice(0, 20)).toEqual([]);
    for (const [action, pass] of [
      ["schedule.see", sched],
      ["webhook.see", hooks],
      ["task.see", tasks],
      ["app.see", apps],
    ] as const) {
      const keys = pass.requests.map(keyOf);
      expect([action, keys.length > 0, keys.length]).toEqual([
        action,
        true,
        new Set(keys).size,
      ]);
    }
  });
});

// ------------------------------------------------------------ failures

describe("row 10: a failure of the policy core", () => {
  const owner: CronjobViewer = {
    userId: U1,
    isOfficeOwner: true,
    canRead: true,
    canManage: true,
    hasRoomAccess: () => true,
  };
  const job: CronjobVisibilityFacts = { makerUserId: U1, liveRoomId: ROOM };
  const hookViewer: WebhookViewer = {
    userId: U1,
    participates: true,
    officeWide: true,
    hasRoomAccess: () => true,
  };
  const hook: WebhookVisibilityFacts = { ownerUserId: U1, liveRoomId: ROOM };
  const taskViewer: TaskViewer = {
    accessibleRoomIds: new Set([ROOM]),
    liveRoomIds: LIVE,
    seesClosedRooms: true,
  };
  const appOwner: AppViewerFacts = {
    userId: U1,
    isOfficeOwner: false,
    hasCreatorRoomAccess: true,
  };
  const app: AppVisibilityFacts = {
    ownerUserId: U1,
    createdByAgentId: A1,
    creatorLive: true,
    creatorRoomId: ROOM,
  };
  type Answer = boolean | "owner" | "viewer" | null;
  const answers = (): Answer[] => [
    cronjobVisibleTo(job, owner),
    projectCronjob(JOB, job, owner)?.canManage ?? null,
    webhookVisibleTo(hook, hookViewer),
    taskVisibleTo(ROOM, taskViewer),
    taskVisibleTo(undefined, taskViewer),
    appVisibleTo(app, appOwner),
    appListForm(app, appOwner),
  ];
  const BEFORE: Answer[] = [true, true, true, true, true, true, "owner"];

  // MUTANT: a decide function that reads a failure as access (dies: true,
  // or the owner's form).
  test.each([
    ["schedule-see-facts-invalid", "schedule.see", [false, null]],
    ["webhook-see-facts-invalid", "webhook.see", [false]],
    ["task-see-facts-invalid", "task.see", [false, false]],
    ["app-see-facts-invalid", "app.see", [false, null]],
  ] as const)(
    "%s fires: the action answers not visible, and the event is recorded",
    (id, action, failed) => {
      expect(answers()).toEqual(BEFORE);
      plantFactsInvalid(id);
      takePolicyEvents();
      const at = {
        "schedule.see": [0, 1],
        "webhook.see": [2],
        "task.see": [3, 4],
        "app.see": [5, 6],
      }[action];
      const after = answers();
      const want = [...BEFORE];
      at.forEach((i, j) => (want[i] = failed[j]));
      expect(after).toEqual(want);
      const events = takePolicyEvents();
      expect(events.length).toBeGreaterThan(0);
      expect(
        events.every(
          (e) => String(e.kind) === "facts-invalid" && e.action === action,
        ),
      ).toBe(true);
    },
  );

  // A failure of "manage" or "owner" alone: the item stays, without
  // management (canManage false, the viewer's form).
  // MUTANT: projectCronjob or appListForm reads a "manage" or "owner"
  // failure as yes (dies: canManage true, the owner's form).
  test("a failure of manage or owner alone keeps the item, with no management", () => {
    plantFactsInvalid("schedule-see-facts-invalid", "manage");
    expect([
      cronjobVisibleTo(job, owner),
      projectCronjob(JOB, job, owner)?.canManage,
    ]).toEqual([true, false]);
    restorePlantedPolicies();
    plantFactsInvalid("app-see-facts-invalid", "owner");
    expect([appVisibleTo(app, appOwner), appListForm(app, appOwner)]).toEqual([
      true,
      "viewer",
    ]);
  });

  test("no rules loaded: every action answers not visible", () => {
    unloadCedarPoliciesForTest();
    expect(answers()).toEqual([false, null, false, false, false, false, null]);
  });
});

// ------------------------------------------------------- the builders

describe("row 10: the viewer builders give only facts the rules call valid", () => {
  // The forbids hold builder invariants: if a builder broke one, an item
  // would drop with a facts-invalid event. These walk the identity
  // builders over every scope, role, capability set and room limit (a
  // user session always with its user).
  const caps: Capability[][] = [
    [],
    ["cron:read"],
    ["cron:own"],
    ["cron:own", "cron:read"],
    ["cron:manage"],
    ["cron:read", "cron:manage"],
    ["cron:own", "cron:manage"],
    ["webhook:read"],
  ] as Capability[][];
  function* identities(): Generator<Identity> {
    for (const scope of ["user", "agent", "api", "cron-run", "app"] as const)
      for (const role of ["owner", "member"] as const)
        for (const userId of [U1, null])
          for (const capabilities of caps)
            for (const rooms of [undefined, [ROOM]])
              for (const agentId of [undefined, "", A1]) {
                // A user session always has its user (identityFromSession).
                if (scope === "user" && userId === null) continue;
                yield {
                  scope,
                  role,
                  userId,
                  capabilities,
                  ...(agentId !== undefined
                    ? scope === "app"
                      ? { ownerAgentId: agentId }
                      : { agentId }
                    : {}),
                  ...(rooms ? { apiTokenLimits: { rooms } } : {}),
                } as unknown as Identity;
              }
  }

  test("cronjobViewerForIdentity and webhookViewerForIdentity hold the invariants the forbids name", () => {
    const wrong: string[] = [];
    let ownOnly = 0;
    for (const identity of identities()) {
      const c = cronjobViewerForIdentity(identity, () => true);
      if (c.isOfficeOwner && c.userId === null)
        wrong.push(`schedule owner with no user ${JSON.stringify(identity)}`);
      if (c.ownAgentId) {
        ownOnly++;
        if (c.isOfficeOwner || c.canManage)
          wrong.push(`schedule own-only ${JSON.stringify(identity)}`);
      }
      for (const isOwner of [false, true]) {
        const w = webhookViewerForIdentity(
          identity,
          () => isOwner,
          () => true,
        );
        if (
          w.officeWide &&
          (!w.participates || w.userId === null || w.ownNeedsRoom)
        )
          wrong.push(`webhook office-wide ${JSON.stringify(identity)}`);
      }
    }
    expect(wrong).toEqual([]);
    // The enabling condition: the walk reaches own-only viewers.
    expect(ownOnly).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------ the proofs

describe("row 10: the proofs", () => {
  test.each(ACTIONS)(
    "%s has a property that must hold, and its file exists",
    (action) => {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      expect([action, checks.length > 0]).toEqual([action, true]);
      const missing = checks
        .map((c) => c.property)
        .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
      expect(missing).toEqual([]);
    },
  );
});
