// Row 15, the app host rules (task 00d83732 slice 15): app.request (the
// HTTP relay's rule for a request that may change state, the WebSocket
// upgrade's Origin, and whether a request with no app session may be
// bounced into the sign-in) and the parts of app.open that need no office:
// the facts no viewer has, the cells the loader does not read, a failure.
// Cedar decides (rules/app.cedar) on finite facts; no shadow (the PM's
// standing ruling for finite facts), so these grids are the check. The
// office grid of app.open is server/test-support/app-open-grid.test.ts.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/apps-frozen.ts. The header grid runs on real Request
// objects, so the classifier is tested on the raw strings: every method,
// Sec-Fetch-Site, Origin and mode/dest pair below, empty and mixed-case
// values included (an empty header is present, not absent).

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  appHttpRequestAllowed,
  mayInitiateHandshake,
  originAllowed,
} from "../app-auth.ts";
import {
  frozenAppHttpRequestAllowed,
  frozenMayInitiateHandshake,
  frozenOriginAllowed,
} from "../test-support/apps-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";

type OpenReq = Extract<PolicyRequest, { action: "app.open" }>;
type HostReq = Extract<PolicyRequest, { action: "app.request" }>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

function seen<T>(fn: () => T): { value: T; requests: HostReq[] } {
  const requests: HostReq[] = [];
  const off = onDecision((req) => {
    if (req.action === "app.request") requests.push(req as HostReq);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

// ------------------------------------------------------------ the headers

const HOST = "hello-ab12.apps.example";
const OWN = `https://${HOST}`;
// The methods as a client sends them: Request upper-cases the standard ones
// ("post", "get") and keeps an extension method as it is.
const METHODS = [
  "GET",
  "HEAD",
  "OPTIONS",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "post",
  "get",
  "PROPFIND",
];
const SITES: (string | null)[] = [
  null,
  "same-origin",
  "none",
  "same-site",
  "cross-site",
  "",
  "Same-Origin",
  "junk",
];
const ORIGINS: (string | null)[] = [
  null,
  "null",
  "",
  OWN,
  `${OWN}/`,
  `http://${HOST}`,
  `HTTPS://${HOST}`,
  "https://other-cd34.apps.example",
  "https://office.example",
  "NULL",
];
// [mode, dest]: a navigation, an iframe, a fetch, a subresource, empty
// values, half a pair, and a mixed-case mode.
const MODE_DEST: [string | null, string | null][] = [
  [null, null],
  ["navigate", "document"],
  ["navigate", "iframe"],
  ["cors", "empty"],
  ["no-cors", "image"],
  ["", ""],
  ["navigate", null],
  [null, "document"],
  ["Navigate", "document"],
];
const USERS: (string | null)[] = [null, "?1", ""];

function request(
  method: string,
  headers: Record<string, string | null>,
): { req: Request; readBack: string[] } {
  const init = new Headers();
  for (const [k, v] of Object.entries(headers)) if (v !== null) init.set(k, v);
  const req = new Request(`${OWN}/x`, { method, headers: init });
  // The enabling condition: each header reads back as it was set, an empty
  // one as "" and an absent one as null.
  const readBack: string[] = [];
  for (const [k, v] of Object.entries(headers))
    if (req.headers.get(k) !== v)
      readBack.push(
        `${method} ${k}: set ${String(v)}, read ${String(req.headers.get(k))}`,
      );
  return { req, readBack };
}

describe("app.request: the Cedar rules on the raw headers", () => {
  // MUTANT: in the rules, pass every safe method or only GET, drop the
  // Sec-Fetch-Site check, pass a "null" Origin without same-origin, or drop
  // the Origin check; in the classifier, read an empty header as absent,
  // compare Sec-Fetch-Site or Origin without case, or accept a trailing
  // slash (each dies on the list).
  test("the HTTP relay answers as the frozen appHttpRequestAllowed on every method, Sec-Fetch-Site and Origin", () => {
    const wrong: string[] = [];
    const readBack: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<boolean>();
    const methods = new Set<string>();
    for (const method of METHODS)
      for (const site of SITES)
        for (const origin of ORIGINS) {
          const r = request(method, { "sec-fetch-site": site, origin });
          readBack.push(...r.readBack);
          methods.add(r.req.method);
          const ts = frozenAppHttpRequestAllowed(r.req, HOST);
          const { value: live, requests } = seen(() =>
            appHttpRequestAllowed(r.req, HOST),
          );
          answers.add(ts);
          if (requests.length !== 1)
            wrong.push(
              `${method} ${site} ${origin}: ${requests.length} decisions`,
            );
          for (const q of requests)
            for (const k of ["use", "method", "site", "origin"] as const)
              reached.add(`${k}=${q.resource[k]}`);
          if (live !== ts)
            wrong.push(
              `${method} / ${String(site)} / ${String(origin)}: frozen ${ts}, live ${String(live)}`,
            );
        }
    expect(readBack).toEqual([]);
    expect(methods.has("PROPFIND")).toBe(true);
    expect([...answers].sort()).toEqual([false, true]);
    expect([...reached].sort()).toEqual(
      [
        "use=http",
        "method=get",
        "method=safe",
        "method=other",
        "site=absent",
        "site=same-origin",
        "site=none",
        "site=other",
        "origin=absent",
        "origin=null",
        "origin=own",
        "origin=other",
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 20_000);

  // MUTANT: an upgrade that passes a "null" Origin, an empty one, or one
  // with a trailing slash; or refuses an absent one (each dies on the list).
  test("the upgrade answers as the frozen originAllowed on every Origin", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const origin of ORIGINS) {
      const ts = frozenOriginAllowed(origin, HOST);
      const { value: live, requests } = seen(() => originAllowed(origin, HOST));
      if (requests.length !== 1)
        wrong.push(`${String(origin)}: ${requests.length} decisions`);
      for (const q of requests)
        reached.add(`${q.resource.use} origin=${q.resource.origin}`);
      if (live !== ts)
        wrong.push(`${String(origin)}: frozen ${ts}, live ${String(live)}`);
    }
    expect([...reached].sort()).toEqual(
      [
        "upgrade origin=absent",
        "upgrade origin=null",
        "upgrade origin=own",
        "upgrade origin=other",
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: a handshake on any safe method, on any navigation (not only to
  // a document), or with Fetch Metadata read from mode and dest only; a
  // classifier that reads an empty header as absent (each dies on the
  // list).
  test("the handshake answers as the frozen mayInitiateHandshake on every method and Fetch Metadata", () => {
    const wrong: string[] = [];
    const readBack: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<boolean>();
    for (const method of METHODS)
      for (const site of SITES)
        for (const [mode, dest] of MODE_DEST)
          for (const user of USERS) {
            const r = request(method, {
              "sec-fetch-site": site,
              "sec-fetch-mode": mode,
              "sec-fetch-dest": dest,
              "sec-fetch-user": user,
            });
            readBack.push(...r.readBack);
            const ts = frozenMayInitiateHandshake(r.req);
            const { value: live, requests } = seen(() =>
              mayInitiateHandshake(r.req),
            );
            answers.add(ts);
            if (requests.length !== 1)
              wrong.push(`${method}: ${requests.length} decisions`);
            for (const q of requests)
              for (const k of [
                "use",
                "method",
                "fetchMeta",
                "navigateDocument",
              ] as const)
                reached.add(`${k}=${String(q.resource[k])}`);
            if (live !== ts)
              wrong.push(
                `${method} / ${String(site)} / ${String(mode)} ${String(dest)} / ${String(user)}: frozen ${ts}, live ${String(live)}`,
              );
          }
    expect(readBack).toEqual([]);
    expect([...answers].sort()).toEqual([false, true]);
    expect([...reached].sort()).toEqual(
      [
        "use=handshake",
        "method=get",
        "method=safe",
        "method=other",
        "fetchMeta=false",
        "fetchMeta=true",
        "navigateDocument=false",
        "navigateDocument=true",
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 20_000);

  // Each header alone, set empty, is Fetch Metadata: a GET that carries only
  // one empty Sec-Fetch header is no navigation, so it is not bounced.
  // MUTANT: fetchMeta read from mode and dest only, or with a truthiness
  // test (dies here).
  test("one empty Sec-Fetch header of any of the four stops the bounce", () => {
    const answers = [
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "sec-fetch-user",
    ].map((name) => [
      name,
      mayInitiateHandshake(request("GET", { [name]: "" }).req),
    ]);
    expect(answers).toEqual([
      ["sec-fetch-site", false],
      ["sec-fetch-mode", false],
      ["sec-fetch-dest", false],
      ["sec-fetch-user", false],
    ]);
    // The enabling condition: with none of them, a GET is bounced.
    expect(mayInitiateHandshake(request("GET", {}).req)).toBe(true);
  });
});

// ------------------------------------------------------------ app.open cells

const viewer = (
  over: Partial<OpenReq["principal"]> = {},
): OpenReq["principal"] => ({
  kind: "member",
  known: true,
  packNoApps: false,
  isOfficeOwner: false,
  hasUser: true,
  ...over,
});
const place = (
  over: Partial<OpenReq["resource"]> = {},
): OpenReq["resource"] => ({
  ownApp: false,
  hasCreator: false,
  creatorLive: false,
  creatorRoomAccess: false,
  ...over,
});
const open = (p: OpenReq["principal"], r: OpenReq["resource"]): OpenReq => ({
  action: "app.open",
  principal: p,
  resource: r,
  context: {},
});
const verdict = (req: PolicyRequest): string => {
  const d = decide(req);
  return d.allow ? "allow" : d.code;
};

describe("app.open: the cells the loader does not read", () => {
  // The loader reads no app facts for an unknown member, a dead agent or a
  // pack with no apps area (lookup economy), so the office grid never sends
  // Cedar such a viewer with an own app or a room answer. The known and
  // pack terms decide those cells: called directly. MUTANT: drop `known` or
  // `!packNoApps` from the permit (each dies here; the office grid stays
  // green).
  test("an unknown viewer, a dead agent or a pack with no apps area opens no app, own or by its room", () => {
    const ownByRoom = place({
      ownApp: true,
      hasCreator: true,
      creatorLive: true,
      creatorRoomAccess: true,
    });
    const byRoom = place({
      hasCreator: true,
      creatorLive: true,
      creatorRoomAccess: true,
    });
    const own = place({ ownApp: true });
    const rows: [string, OpenReq["principal"], OpenReq["resource"], string][] =
      [];
    for (const kind of ["member", "token", "agent"])
      for (const [name, r] of [
        ["own", own],
        ["by room", byRoom],
        ["own by room", ownByRoom],
      ] as const) {
        // The enabling condition: a known viewer with no pack opens it (a
        // token its own app only with the room answer).
        rows.push([
          `${kind} known, ${name}`,
          viewer({ kind }),
          r,
          kind === "token" && r === own ? "forbidden" : "allow",
        ]);
        rows.push([
          `${kind} with a pack with no apps area, ${name}`,
          viewer({ kind, packNoApps: true }),
          r,
          "forbidden",
        ]);
        // An unknown member reads no room answer (no record, no rooms).
        if (kind !== "member" || r === own)
          rows.push([
            `${kind} unknown, ${name}`,
            viewer({ kind, known: false }),
            r,
            "forbidden",
          ]);
      }
    // A dead agent whose manager is an office owner.
    rows.push([
      "agent dead, an owner's",
      viewer({ kind: "agent", known: false, isOfficeOwner: true }),
      place(),
      "forbidden",
    ]);
    rows.push([
      "agent alive, an owner's",
      viewer({ kind: "agent", isOfficeOwner: true }),
      place(),
      "allow",
    ]);
    expect(
      rows.map(([name, p, r]) => `${name}: ${verdict(open(p, r))}`),
    ).toEqual(rows.map(([name, , , want]) => `${name}: ${want}`));
    takePolicyEvents();
  });

  // A room-limited token opens its own app only with the room answer; a
  // member and an agent do not need it. MUTANT: drop the token's room
  // condition, or ask it of every kind (each dies here).
  test("only a room-limited token needs the room answer for its own app", () => {
    const cells = ["member", "token", "agent"].flatMap((kind) =>
      [false, true].map((room) => {
        const r = place({
          ownApp: true,
          hasCreator: room,
          creatorLive: room,
          creatorRoomAccess: room,
        });
        return `${kind} room ${room}: ${verdict(open(viewer({ kind }), r))}`;
      }),
    );
    expect(cells).toEqual([
      "member room false: allow",
      "member room true: allow",
      "token room false: forbidden",
      "token room true: allow",
      "agent room false: allow",
      "agent room true: allow",
    ]);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ facts-invalid

describe("app.*: the facts no viewer, app or request has", () => {
  const httpReq = (): HostReq => ({
    action: "app.request",
    principal: {},
    resource: {
      use: "http",
      method: "other",
      site: "same-origin",
      origin: "own",
      fetchMeta: false,
      navigateDocument: false,
    },
    context: {},
  });
  const handshake = (): HostReq => ({
    action: "app.request",
    principal: {},
    resource: {
      use: "handshake",
      method: "get",
      site: "absent",
      origin: "absent",
      fetchMeta: true,
      navigateDocument: true,
    },
    context: {},
  });
  const upgrade = (): HostReq => ({
    action: "app.request",
    principal: {},
    resource: {
      use: "upgrade",
      method: "get",
      site: "absent",
      origin: "own",
      fetchMeta: false,
      navigateDocument: false,
    },
    context: {},
  });
  type Row = [string, () => PolicyRequest, (r: PolicyRequest) => void];
  const o = (r: PolicyRequest) => r as OpenReq;
  const h = (r: PolicyRequest) => r as HostReq;
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: Row[] = [
    [
      "a viewer kind that does not exist",
      () => open(viewer(), place()),
      (r) => (o(r).principal.kind = "guest"),
    ],
    [
      "a member with no user",
      () => open(viewer(), place()),
      (r) => (o(r).principal.hasUser = false),
    ],
    [
      "an unknown member who is an office owner",
      () => open(viewer({ known: false }), place()),
      (r) => (o(r).principal.isOfficeOwner = true),
    ],
    [
      "an unknown member with a pack",
      () => open(viewer({ known: false }), place()),
      (r) => (o(r).principal.packNoApps = true),
    ],
    [
      "an unknown member with a room answer",
      () =>
        open(
          viewer({ known: false }),
          place({ hasCreator: true, creatorLive: true }),
        ),
      (r) => (o(r).resource.creatorRoomAccess = true),
    ],
    [
      "an office owner with a pack",
      () => open(viewer({ isOfficeOwner: true }), place()),
      (r) => (o(r).principal.packNoApps = true),
    ],
    [
      "a token that is an office owner",
      () => open(viewer({ kind: "token" }), place()),
      (r) => (o(r).principal.isOfficeOwner = true),
    ],
    [
      "an office owner with no user",
      () => open(viewer({ kind: "agent", isOfficeOwner: true }), place()),
      (r) => (o(r).principal.hasUser = false),
    ],
    [
      "an own app with no user",
      () => open(viewer({ kind: "agent", hasUser: false }), place()),
      (r) => (o(r).resource.ownApp = true),
    ],
    [
      "a live creator that does not exist",
      () => open(viewer(), place()),
      (r) => (o(r).resource.creatorLive = true),
    ],
    [
      "a room answer on a creator not in a live room",
      () => open(viewer(), place({ hasCreator: true })),
      (r) => (o(r).resource.creatorRoomAccess = true),
    ],
    [
      "a room answer with no user",
      () =>
        open(
          viewer({ kind: "agent", hasUser: false }),
          place({ hasCreator: true, creatorLive: true }),
        ),
      (r) => (o(r).resource.creatorRoomAccess = true),
    ],
    ["a use that does not exist", httpReq, (r) => (h(r).resource.use = "ws")],
    [
      "a method that is not classified",
      httpReq,
      (r) => (h(r).resource.method = "POST"),
    ],
    [
      "a site that is not classified",
      httpReq,
      (r) => (h(r).resource.site = "cross-site"),
    ],
    [
      "an origin that is not classified",
      httpReq,
      (r) => (h(r).resource.origin = OWN),
    ],
    [
      "a navigation with no Fetch Metadata",
      () => {
        const q = handshake();
        q.resource.navigateDocument = false;
        q.resource.fetchMeta = false;
        return q;
      },
      (r) => (h(r).resource.navigateDocument = true),
    ],
    [
      "Fetch Metadata on the relay's rule",
      httpReq,
      (r) => (h(r).resource.fetchMeta = true),
    ],
    [
      "an upgrade that is not a GET",
      upgrade,
      (r) => (h(r).resource.method = "other"),
    ],
    [
      "a Sec-Fetch-Site on an upgrade",
      upgrade,
      (r) => (h(r).resource.site = "same-origin"),
    ],
    [
      "Fetch Metadata on an upgrade",
      upgrade,
      (r) => (h(r).resource.fetchMeta = true),
    ],
    [
      "a Sec-Fetch-Site value on the handshake",
      handshake,
      (r) => (h(r).resource.site = "same-origin"),
    ],
    [
      "an Origin on the handshake",
      handshake,
      (r) => (h(r).resource.origin = "own"),
    ],
  ];
  // MUTANT: drop one condition of app-facts-invalid or request-facts-invalid
  // (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = make();
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const spoiled = structuredClone(req);
      spoil(spoiled);
      const d = decide(spoiled);
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", req.action]],
      );
    },
  );
});

// ------------------------------------------------------------ the proofs

describe("app.*: the proofs", () => {
  test("every app action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of ["app.open", "app.request"] as const) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

// ------------------------------------------------------------ failures

describe("app.request: a failure of the policy core", () => {
  // A request each rule passes today: a same-origin POST, an upgrade from
  // the app's own origin, a document navigation with no session.
  const answers = () => [
    appHttpRequestAllowed(
      request("POST", { "sec-fetch-site": "same-origin", origin: OWN }).req,
      HOST,
    ),
    appHttpRequestAllowed(request("GET", {}).req, HOST),
    originAllowed(OWN, HOST),
    originAllowed(null, HOST),
    mayInitiateHandshake(
      request("GET", {
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-fetch-site": "none",
      }).req,
    ),
  ];

  // MUTANT: a caller that reads a failure as an allow (`!== false` for
  // `=== true`), at any of the three rules (dies on the list).
  test("no rules loaded: every rule refuses", () => {
    expect(answers()).toEqual([true, true, true, true, true]);
    unloadCedarPoliciesForTest();
    planted = true;
    const { value, requests } = seen(answers);
    expect(value).toEqual([false, false, false, false, false]);
    expect(requests.map((r) => decide(r))).toEqual(
      Array(5).fill({ allow: false, code: POLICY_ENGINE_ERROR, rule: null }),
    );
    takePolicyEvents();
  });

  test("facts-invalid: every rule refuses, recorded as facts-invalid", () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("request-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    const end = text.indexOf("};", unless);
    expect([at > 0, unless > at, end > unless]).toEqual([true, true, true]);
    planted = true;
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`,
    );
    expect(answers()).toEqual([false, false, false, false, false]);
    const events = takePolicyEvents().map(
      (e) => `${String(e.kind)} ${e.action}`,
    );
    expect(events.length).toBeGreaterThan(0);
    expect(events.filter((e) => e !== "facts-invalid app.request")).toEqual([]);
  });
});
