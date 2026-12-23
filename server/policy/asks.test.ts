// Row 18, who answers an ask (task 00d83732 slice 18): ask.see (who sees
// and answers an ask; use "sudo" adds the owner role), ask.ownerView (an
// office owner who sees another member's ask), ask.name (who may open a
// sudo request, and whom a sudo or secret request may name) and ask.answer
// (the pass-on card and a copy of the member's own value). Cedar decides
// (rules/ask.cedar) on finite facts; no shadow (the PM's standing ruling for
// finite facts), so these grids are the check. The office grid is
// server/test-support/asks-office.test.ts.
//
// The oracle is the TS as it decided before the switch: askVisibleTo and
// askShownToOwnerAsOther frozen in server/test-support/asks-frozen.ts; the
// open and answer checks of sudo-requests.ts and secret-requests.ts frozen
// below, verbatim at main 50ddb196 but for the names. No answer changes.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AskEntry, SecretAskRequest } from "../../shared/types.ts";
import {
  askShownToOwnerAsOther,
  askShownToOwnerAsOtherChecked,
  askVisibleTo,
  askVisibleToChecked,
  type AskAudienceDeps,
} from "../ask-audience.ts";
import {
  frozenAskShownToOwnerAsOther,
  frozenAskVisibleTo,
} from "../test-support/asks-frozen.ts";
import { askAnswer, askName, askValueKind, type AskNameInput } from "./asks.ts";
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

type Req<A extends PolicyRequest["action"]> = Extract<
  PolicyRequest,
  { action: A }
>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// The decisions of one action that fn makes, with fn's answer.
function seen<T>(
  actions: string[],
  fn: () => T,
): { value: T; requests: PolicyRequest[] } {
  const requests: PolicyRequest[] = [];
  const off = onDecision((req) => {
    if (actions.includes(req.action)) requests.push(req);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

function reach(req: PolicyRequest, reached: Set<string>) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`${req.action} principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource))
    reached.add(`${req.action} resource.${k}=${String(v)}`);
}

const verdict = (req: PolicyRequest): string => {
  const d = decide(req);
  return d.allow ? "allow" : d.code;
};

// ------------------------------------------------------------ the kinds

describe("askValueKind", () => {
  // A kind from a later release loads (knownValueRequest in
  // shared/types.ts) and is "other": a value request that is no secret or
  // variable, as the old rule read it. MUTANT: a secret (no kind on disk)
  // read as "none", any kind mapped to another, or a later kind passed
  // through as written (dies on the list).
  test("names each value request exactly: none, a secret with no kind, each kind, and a later release's kind", () => {
    const kinds = [
      undefined,
      {},
      { kind: "variable" as const },
      { kind: "mcp-server" as const },
      { kind: "discord-bot" as const },
      { kind: "pass-on" as const },
      { kind: "later-kind" } as unknown as { kind: "variable" },
    ].map((s): string => askValueKind(s));
    expect(kinds).toEqual([
      "none",
      "secret",
      "variable",
      "mcp-server",
      "discord-bot",
      "pass-on",
      "other",
    ]);
  });
});

// ------------------------------------------------------------ ask.see grid

// One world around the agent "a1" (room "r1"), for one viewer.
interface World {
  // The agent sits in a live room.
  roomKnown: boolean;
  // The viewer reaches the room, and hides it.
  sees: boolean;
  hides: boolean;
  // The audience gives u-o the owner reach (false: a room-limited token's
  // audience, askAudienceFor).
  ownerReach: boolean;
  // The agent's manager.
  manager: string | null;
}

const USERS = ["u-o", "u-m", "u-x"] as const;
// u-o is the only member with the owner role.
const roleOwner = (id: string) => id === "u-o";

function audienceOf(w: World, viewer: string | null): AskAudienceDeps {
  return {
    isOfficeOwner: (id) => w.ownerReach && id === "u-o",
    agentRoomId: (agentId) => (agentId === "a1" && w.roomKnown ? "r1" : null),
    canSeeRoom: (id) => w.sees && id === viewer,
    roomHidden: (id) => w.hides && id === viewer,
    roomMemberIds: () => [...USERS],
    agentManagerId: (agentId) => (agentId === "a1" ? w.manager : undefined),
  };
}

function worlds(): World[] {
  const out: World[] = [];
  for (const ownerReach of [true, false])
    for (const manager of ["u-x", "u-o"]) {
      out.push({
        roomKnown: false,
        sees: false,
        hides: false,
        ownerReach,
        manager,
      });
      out.push({
        roomKnown: true,
        sees: false,
        hides: false,
        ownerReach,
        manager,
      });
      for (const hides of [false, true])
        out.push({ roomKnown: true, sees: true, hides, ownerReach, manager });
    }
  return out;
}

// "later-kind": a kind from a later release (askValueKind "other").
const KINDS = [
  undefined,
  "variable",
  "mcp-server",
  "discord-bot",
  "pass-on",
  "later-kind",
] as const;

// The value requests: none, a personal request of each kind with each
// owner, and an office request of each kind for every owner or one.
function secrets(): (SecretAskRequest | undefined)[] {
  const out: (SecretAskRequest | undefined)[] = [undefined];
  for (const kind of KINDS) {
    const base = {
      requestId: "q",
      name: "N",
      reason: "r",
      ...(kind ? { kind } : {}),
    };
    for (const ownerUserId of [undefined, "u-o", "u-m", "u-x"])
      out.push({
        ...base,
        scope: "personal",
        ...(ownerUserId ? { ownerUserId } : {}),
      } as unknown as SecretAskRequest);
    for (const answerUserId of [undefined, "u-o", "u-x"])
      out.push({
        ...base,
        scope: "office",
        ...(answerUserId ? { answerUserId } : {}),
      } as unknown as SecretAskRequest);
  }
  return out;
}

function entries(): AskEntry[] {
  const out: AskEntry[] = [];
  let n = 0;
  const base = (over: Partial<AskEntry>): AskEntry =>
    ({
      id: `k${n++}`,
      agentId: "a1",
      prompt: "p",
      createdAt: 1,
      updatedAt: 1,
      ...over,
    }) as AskEntry;
  for (const memberUserId of ["u-m", "u-o", undefined])
    for (const otherMemberUserIds of [undefined, ["u-x"]]) {
      const named = {
        ...(memberUserId ? { memberUserId } : {}),
        ...(otherMemberUserIds ? { otherMemberUserIds } : {}),
      };
      for (const room of [false, true]) {
        const r = room ? { room: true as const } : {};
        for (const secret of secrets())
          out.push(base({ ...named, ...r, ...(secret ? { secret } : {}) }));
        out.push(
          base({
            ...named,
            ...r,
            sudo: { requestId: "s", command: "c", cwd: "/" },
          }),
        );
      }
      // An ask with no agent: the office's page, or an app's.
      out.push(base({ ...named, agentId: "" }));
      out.push(
        base({
          ...named,
          agentId: "",
          app: { name: "x" },
        } as Partial<AskEntry>),
      );
    }
  return out;
}

describe("ask.see and ask.ownerView: the Cedar rules", () => {
  // MUTANT: in the rules, drop any term of ask-see or ask-owner-view (the
  // agent, room, office, answerer, room ask, hidden, member, owner, kind,
  // request member, manager, sudo role or audience owner term); read a
  // secret as "none"; in the wrapper, run ask.ownerView when ask.see
  // answered true, or skip it when false (each dies on the list).
  test("askVisibleTo, askShownToOwnerAsOther and the sudo answer match the frozen rules on every viewer, ask and world", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<string>();
    const all = entries();
    for (const w of worlds())
      for (const viewer of [...USERS, null]) {
        const deps = audienceOf(w, viewer);
        for (const entry of all) {
          const tag = () =>
            `${viewer} ${JSON.stringify(w)} ${JSON.stringify({ ...entry, prompt: undefined, createdAt: undefined, updatedAt: undefined })}`;
          const see = frozenAskVisibleTo(entry, viewer, deps);
          const other = frozenAskShownToOwnerAsOther(entry, viewer, deps);
          const sudo =
            see &&
            viewer !== null &&
            deps.isOfficeOwner(viewer) &&
            roleOwner(viewer);
          const a = seen(["ask.see"], () => askVisibleTo(entry, viewer, deps));
          const b = seen(["ask.see", "ask.ownerView"], () =>
            askShownToOwnerAsOther(entry, viewer, deps),
          );
          const c = seen(["ask.see"], () =>
            askVisibleToChecked(entry, viewer, deps, { roleOwner }),
          );
          for (const r of [...a.requests, ...b.requests, ...c.requests])
            reach(r, reached);
          answers.add(`${see} ${other} ${sudo}`);
          if (a.value !== see) wrong.push(`see ${tag()}: frozen ${see}`);
          if (b.value !== other)
            wrong.push(`ownerView ${tag()}: frozen ${other}`);
          if (c.value !== sudo) wrong.push(`sudo ${tag()}: frozen ${sudo}`);
          if (a.requests.length !== 1)
            wrong.push(`see ${tag()}: ${a.requests.length} decisions`);
          if (c.requests.length !== 1)
            wrong.push(`sudo ${tag()}: ${c.requests.length} decisions`);
          // ask.ownerView runs once, and only when ask.see said no.
          const views = b.requests.map((r) => r.action);
          const wantViews = see ? ["ask.see"] : ["ask.see", "ask.ownerView"];
          if (JSON.stringify(views) !== JSON.stringify(wantViews))
            wrong.push(`ownerView ${tag()}: decisions ${views.join(",")}`);
          if (wrong.length > 20) break;
        }
      }
    expect(wrong).toEqual([]);
    // The enabling conditions: every combination the rules tell apart.
    expect([...answers].sort()).toEqual(
      [
        "false false false",
        "false true false",
        "true false false",
        "true false true",
      ].sort(),
    );
    const bools = (action: string, side: string, keys: string[]) =>
      keys.flatMap((k) => [
        `${action} ${side}.${k}=false`,
        `${action} ${side}.${k}=true`,
      ]);
    const want = [
      ...bools("ask.see", "principal", [
        "hasUser",
        "isOfficeOwner",
        "roleOwner",
        "isAskMember",
        "isRequestMember",
        "isSecretOwner",
      ]),
      ...bools("ask.see", "resource", [
        "hasAgent",
        "roomKnown",
        "canSeeRoom",
        "roomAsk",
        "roomHidden",
        "answerUserSet",
        "answerIsViewer",
        "ownerSet",
        "ownerManagesAgent",
        "sudoAsk",
        "isApp",
      ]),
      ...["see", "sudo"].map((u) => `ask.see resource.use=${u}`),
      ...["none", "personal", "office"].map(
        (s) => `ask.see resource.scope=${s}`,
      ),
      ...[
        "none",
        "secret",
        "variable",
        "mcp-server",
        "discord-bot",
        "pass-on",
        "other",
      ].map((k) => `ask.see resource.kind=${k}`),
    ];
    const missing = want.filter((k) => !reached.has(k));
    expect(missing).toEqual([]);
    for (const k of [
      "isOfficeOwner",
      "hasAgent",
      "roomKnown",
      "canSeeRoom",
      "isApp",
      "sudoAsk",
      "roomAsk",
    ])
      expect([
        reached.has(`ask.ownerView resource.${k}=true`) ||
          reached.has(`ask.ownerView principal.${k}=true`),
        reached.has(`ask.ownerView resource.${k}=false`) ||
          reached.has(`ask.ownerView principal.${k}=false`),
      ]).toEqual([true, true]);
    expect(takePolicyEvents()).toEqual([]);
  }, 60_000);
});

// ------------------------------------------------------------ economy

const seeReq = (
  over: Partial<Req<"ask.see">["resource"]> = {},
  p: Partial<Req<"ask.see">["principal"]> = {},
  action: "ask.see" | "ask.ownerView" = "ask.see",
): PolicyRequest =>
  ({
    action,
    principal: {
      hasUser: true,
      isOfficeOwner: false,
      roleOwner: false,
      isAskMember: false,
      isRequestMember: false,
      isSecretOwner: false,
      ...p,
    },
    resource: {
      use: "see",
      hasAgent: true,
      roomKnown: true,
      canSeeRoom: true,
      roomAsk: false,
      roomHidden: false,
      scope: "none",
      answerUserSet: false,
      answerIsViewer: false,
      ownerSet: false,
      kind: "none",
      ownerManagesAgent: false,
      sudoAsk: false,
      isApp: false,
      ...over,
    },
    context: {},
  }) as PolicyRequest;

describe("ask.*: the cells the loader does not read", () => {
  // The loader reads the member facts only on the member path, the hidden
  // answer only on a room ask, the manager only for a member a request
  // names who is neither its owner nor an office owner, and an office owner
  // only for a secret answerer who is not the owner nor the manager's. The
  // permits decide those cells: called directly. MUTANT: in ask-see, an
  // office request that also needs the member term, a room ask that needs
  // it, an office request that reads the hidden answer, or a member path
  // that needs the manager also for the owner; in ask-name, a named owner
  // who must also be an office owner (each dies here; the grids stay green).
  test("each permit decides the cells its loader skips", () => {
    const rows: [string, PolicyRequest, string][] = [
      [
        "an office request for an owner who is no member of the ask",
        seeReq({ scope: "office", kind: "secret" }, { isOfficeOwner: true }),
        "allow",
      ],
      [
        "a room ask for a member it does not name",
        seeReq({ roomAsk: true }),
        "allow",
      ],
      [
        "an office request on a room ask the owner hides",
        seeReq(
          { scope: "office", kind: "secret", roomAsk: true, roomHidden: true },
          { isOfficeOwner: true },
        ),
        "allow",
      ],
      [
        "the request's owner, the agent managed by another",
        seeReq(
          { ownerSet: true, kind: "secret" },
          { isAskMember: true, isSecretOwner: true },
        ),
        "allow",
      ],
      [
        "an office owner a personal request names, its owner gone",
        seeReq(
          { ownerSet: true, kind: "variable" },
          { isAskMember: true, isOfficeOwner: true },
        ),
        "allow",
      ],
      [
        "a member a pass-on names, the owner managing",
        seeReq(
          { ownerSet: true, kind: "pass-on", ownerManagesAgent: true },
          { isAskMember: true, isRequestMember: true },
        ),
        "forbidden",
      ],
      [
        "a member the ask names among others, not the request's member, its owner managing",
        seeReq(
          { ownerSet: true, kind: "secret", ownerManagesAgent: true },
          { isAskMember: true },
        ),
        "forbidden",
      ],
      [
        "an owner's view of an ask with no agent and no app",
        seeReq(
          { hasAgent: false, roomKnown: false, canSeeRoom: false },
          { isOfficeOwner: true },
          "ask.ownerView",
        ),
        "forbidden",
      ],
      [
        "an owner's view of an app's ask with no agent",
        seeReq(
          { hasAgent: false, roomKnown: false, canSeeRoom: false, isApp: true },
          { isOfficeOwner: true },
          "ask.ownerView",
        ),
        "allow",
      ],
      [
        "a sudo answer by the owner role through a token's audience",
        seeReq(
          { use: "sudo", sudoAsk: true },
          { isAskMember: true, roleOwner: true },
        ),
        "forbidden",
      ],
      [
        "a sudo answer by the owner reach with no owner role",
        seeReq(
          { use: "sudo", sudoAsk: true },
          { isAskMember: true, isOfficeOwner: true },
        ),
        "forbidden",
      ],
      [
        "a sudo answer by an owner it names",
        seeReq(
          { use: "sudo", sudoAsk: true },
          { isAskMember: true, isOfficeOwner: true, roleOwner: true },
        ),
        "allow",
      ],
      [
        "a secret open naming its owner, who is also an office owner",
        nameReq("secret", {
          answerSet: true,
          answerIsOwner: true,
          isOfficeOwner: true,
        }),
        "allow",
      ],
      [
        "a secret open for the manager naming an office owner",
        nameReq("secret", {
          answerSet: true,
          forManager: true,
          isOfficeOwner: true,
        }),
        "allow",
      ],
    ];
    expect(rows.map(([name, req]) => `${name}: ${verdict(req)}`)).toEqual(
      rows.map(([name, , want]) => `${name}: ${want}`),
    );
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ ask.name

function nameReq(
  use: string,
  r: Partial<Req<"ask.name">["resource"]> = {},
  limited = false,
): PolicyRequest {
  return {
    action: "ask.name",
    principal: { limited },
    resource: {
      use,
      answerSet: false,
      answerIsOwner: false,
      isOfficeOwner: false,
      forManager: false,
      ...r,
    },
    context: {},
  } as PolicyRequest;
}

// The open checks as they were (sudo-requests.ts open, secret-requests.ts
// open at 50ddb196): true when the open goes on.
const frozenSudoOpener = (limited: boolean) => !limited;
const frozenSudoMember = (memberUserId: string | null, owner: boolean) =>
  !(memberUserId === null || !owner);
const frozenSecretNamed = (
  answerId: string | undefined,
  ownerId: string | undefined,
  forManager: boolean,
  answerIsOfficeOwner: boolean,
) =>
  !(
    answerId !== undefined &&
    answerId !== ownerId &&
    !forManager &&
    !answerIsOfficeOwner
  );

describe("ask.name: the Cedar rules", () => {
  // MUTANT: a limited agent that opens, a member who is no office owner
  // named, a named answerer who is neither owner nor office owner nor for
  // the manager, an unnamed office request refused, or the forManager term
  // dropped (each dies on the list).
  test("sudoOpener, sudo and secret answer as the frozen open checks", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const check = (label: string, input: AskNameInput, want: boolean) => {
      const { value, requests } = seen(["ask.name"], () => askName(input));
      for (const r of requests) reach(r, reached);
      if (requests.length !== 1)
        wrong.push(`${label}: ${requests.length} decisions`);
      if (value !== want)
        wrong.push(`${label}: want ${want}, live ${JSON.stringify(value)}`);
    };
    for (const limited of [false, true])
      check(
        `sudoOpener ${limited}`,
        { use: "sudoOpener", limited: () => limited },
        frozenSudoOpener(limited),
      );
    for (const member of [null, "u-a"])
      for (const owner of [false, true])
        check(
          `sudo ${member} ${owner}`,
          { use: "sudo", memberIsOfficeOwner: () => member !== null && owner },
          frozenSudoMember(member, owner),
        );
    for (const answerId of [undefined, "u-own", "u-a"])
      for (const ownerId of [undefined, "u-own"])
        for (const forManager of [false, true])
          for (const answerOwner of [false, true])
            check(
              `secret ${answerId} ${ownerId} ${forManager} ${answerOwner}`,
              {
                use: "secret",
                answerSet: answerId !== undefined,
                answerIsOwner: answerId !== undefined && answerId === ownerId,
                forManager,
                answerIsOfficeOwner: () =>
                  answerId !== undefined && answerOwner,
              },
              frozenSecretNamed(answerId, ownerId, forManager, answerOwner),
            );
    expect(wrong).toEqual([]);
    for (const k of [
      "answerSet",
      "answerIsOwner",
      "isOfficeOwner",
      "forManager",
    ])
      expect([
        reached.has(`ask.name resource.${k}=true`),
        reached.has(`ask.name resource.${k}=false`),
      ]).toEqual([true, true]);
    expect([
      reached.has("ask.name principal.limited=true"),
      reached.has("ask.name principal.limited=false"),
    ]).toEqual([true, true]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ ask.answer

// The answer checks as they were (secret-requests.ts passOn and copyFrom at
// 50ddb196): true when the answer goes on.
const frozenPassOn = (
  human: boolean,
  userId: string | null,
  fromUserId: string | undefined,
) => !(!human || !userId || !fromUserId || userId !== fromUserId);
const frozenCopyFrom = (
  human: boolean,
  userId: string | null,
  scopeUserId: string,
) => !(!human || !userId || userId === scopeUserId);

describe("ask.answer: the Cedar rules", () => {
  // MUTANT: drop the user, person, owner or scope-user term (each dies on
  // the list; with no user, passOn and copyFrom are refused: S2).
  test("passOn and copyFrom answer as the frozen checks, a call with no user included", () => {
    const wrong: string[] = [];
    for (const human of [false, true])
      for (const userId of [null, "", "u-own", "u-a"]) {
        for (const from of [undefined, "u-own"]) {
          const want = frozenPassOn(human, userId, from);
          const live = askAnswer({
            use: "passOn",
            userId,
            human,
            subjectUserId: from,
          });
          if (live !== want)
            wrong.push(
              `passOn ${human} ${userId} ${from}: want ${want}, live ${JSON.stringify(live)}`,
            );
        }
        for (const scope of ["u-own", "u-a"]) {
          const want = frozenCopyFrom(human, userId, scope);
          const live = askAnswer({
            use: "copyFrom",
            userId,
            human,
            subjectUserId: scope,
          });
          if (live !== want)
            wrong.push(
              `copyFrom ${human} ${userId} ${scope}: want ${want}, live ${JSON.stringify(live)}`,
            );
        }
      }
    expect(wrong).toEqual([]);
    // S2, called directly: a person with no user copies nothing.
    expect(
      verdict({
        action: "ask.answer",
        principal: { hasUser: false, human: true },
        resource: {
          use: "copyFrom",
          isRequestOwner: false,
          isScopeUser: false,
        },
        context: {},
      } as PolicyRequest),
    ).toBe("forbidden");
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("ask.*: the facts no viewer, opener or answerer has", () => {
  type Row = [string, () => PolicyRequest, (r: PolicyRequest) => void];
  const R = (r: PolicyRequest) => r.resource as Record<string, unknown>;
  const P = (r: PolicyRequest) => r.principal as Record<string, unknown>;
  const noUser = () =>
    seeReq({ roomKnown: false, canSeeRoom: false }, { hasUser: false });
  const answerReq = (use: string): PolicyRequest =>
    ({
      action: "ask.answer",
      principal: { hasUser: true, human: true },
      resource: { use, isRequestOwner: false, isScopeUser: false },
      context: {},
    }) as PolicyRequest;
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: Row[] = [
    ["a use that does not exist", () => seeReq(), (r) => (R(r).use = "answer")],
    [
      "a scope that does not exist",
      () => seeReq(),
      (r) => (R(r).scope = "room"),
    ],
    [
      "a kind that does not exist",
      () => seeReq(),
      (r) => (R(r).kind = "password"),
    ],
    [
      "the owner role read on see",
      () => seeReq(),
      (r) => (P(r).roleOwner = true),
    ],
    [
      "an owner answer with no user",
      noUser,
      (r) => (P(r).isOfficeOwner = true),
    ],
    [
      "an owner role with no user",
      () =>
        seeReq(
          { use: "sudo", roomKnown: false, canSeeRoom: false },
          { hasUser: false },
        ),
      (r) => (P(r).roleOwner = true),
    ],
    ["an ask member with no user", noUser, (r) => (P(r).isAskMember = true)],
    [
      "a request member with no user",
      noUser,
      (r) => (P(r).isRequestMember = true),
    ],
    [
      "a request owner with no user",
      () =>
        seeReq(
          {
            roomKnown: false,
            canSeeRoom: false,
            ownerSet: true,
            kind: "secret",
            scope: "personal",
          },
          { hasUser: false },
        ),
      (r) => (P(r).isSecretOwner = true),
    ],
    [
      "the named answerer with no user",
      () =>
        seeReq(
          {
            roomKnown: false,
            canSeeRoom: false,
            answerUserSet: true,
            kind: "secret",
            scope: "office",
          },
          { hasUser: false },
        ),
      (r) => (R(r).answerIsViewer = true),
    ],
    ["a room with no user", noUser, (r) => (R(r).roomKnown = true)],
    ["an owner with no request", () => seeReq(), (r) => (R(r).ownerSet = true)],
    [
      "a scope with no request",
      () => seeReq(),
      (r) => (R(r).scope = "personal"),
    ],
    [
      "a named answerer with no request",
      () => seeReq(),
      (r) => (R(r).answerUserSet = true),
    ],
    [
      "the viewer named as answerer with none named",
      () => seeReq({ scope: "office", kind: "secret" }),
      (r) => (R(r).answerIsViewer = true),
    ],
    [
      "the request's owner with no owner",
      () => seeReq({ scope: "personal", kind: "secret" }),
      (r) => (P(r).isSecretOwner = true),
    ],
    [
      "a room for an ask with no agent",
      () => seeReq({ hasAgent: false, roomKnown: false, canSeeRoom: false }),
      (r) => (R(r).roomKnown = true),
    ],
    [
      "a room seen that is not known",
      () => seeReq({ roomKnown: false, canSeeRoom: false }),
      (r) => (R(r).canSeeRoom = true),
    ],
    [
      "a hidden room on an ask that is no room ask",
      () => seeReq(),
      (r) => (R(r).roomHidden = true),
    ],
    [
      "a hidden room not seen",
      () => seeReq({ roomAsk: true, canSeeRoom: false }),
      (r) => (R(r).roomHidden = true),
    ],
    [
      "an ask member out of the room",
      () => seeReq({ canSeeRoom: false }),
      (r) => (P(r).isAskMember = true),
    ],
    [
      "a manager answer with no owner",
      () => seeReq({}, { isAskMember: true }),
      (r) => (R(r).ownerManagesAgent = true),
    ],
    [
      "a manager answer for no ask member",
      () => seeReq({ scope: "personal", kind: "secret", ownerSet: true }),
      (r) => (R(r).ownerManagesAgent = true),
    ],
    ["an app with an agent", () => seeReq(), (r) => (R(r).isApp = true)],
    [
      "a name use that does not exist",
      () => nameReq("sudo"),
      (r) => (R(r).use = "room"),
    ],
    [
      "a limited opener read on a name",
      () => nameReq("sudo"),
      (r) => (P(r).limited = true),
    ],
    [
      "a named answerer on a sudo",
      () => nameReq("sudo"),
      (r) => (R(r).answerSet = true),
    ],
    [
      "a named owner on a sudo",
      () => nameReq("sudo"),
      (r) => (R(r).answerIsOwner = true),
    ],
    [
      "the manager's on a sudo",
      () => nameReq("sudo"),
      (r) => (R(r).forManager = true),
    ],
    [
      "an office owner read for an opener",
      () => nameReq("sudoOpener"),
      (r) => (R(r).isOfficeOwner = true),
    ],
    [
      "a named owner with no one named",
      () => nameReq("secret"),
      (r) => (R(r).answerIsOwner = true),
    ],
    [
      "an office owner with no one named",
      () => nameReq("secret"),
      (r) => (R(r).isOfficeOwner = true),
    ],
    [
      "an answer use that does not exist",
      () => answerReq("passOn"),
      (r) => (R(r).use = "save"),
    ],
    [
      "a request owner with no user",
      () =>
        ({
          ...answerReq("passOn"),
          principal: { hasUser: false, human: true },
        }) as PolicyRequest,
      (r) => (R(r).isRequestOwner = true),
    ],
    [
      "a scope user with no user",
      () =>
        ({
          ...answerReq("copyFrom"),
          principal: { hasUser: false, human: true },
        }) as PolicyRequest,
      (r) => (R(r).isScopeUser = true),
    ],
    [
      "a request owner on a copy",
      () => answerReq("copyFrom"),
      (r) => (R(r).isRequestOwner = true),
    ],
    [
      "a scope user on a pass-on",
      () => answerReq("passOn"),
      (r) => (R(r).isScopeUser = true),
    ],
  ];
  // MUTANT: drop one condition of ask-facts-invalid, name-facts-invalid or
  // answer-facts-invalid (dies on its row).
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

describe("ask.*: the proofs", () => {
  test("every action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of [
      "ask.see",
      "ask.ownerView",
      "ask.name",
      "ask.answer",
    ] as const) {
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

describe("ask.*: a failure of the policy core", () => {
  const w: World = {
    roomKnown: true,
    sees: true,
    hides: false,
    ownerReach: true,
    manager: "u-m",
  };
  // A plain ask named to u-m, in a room u-o sees: u-o does not see it as
  // its own and sees it as another member's.
  const plain = {
    id: "k-plain",
    agentId: "a1",
    memberUserId: "u-m",
    prompt: "p",
    createdAt: 1,
    updatedAt: 1,
  } as AskEntry;
  const sudo = {
    ...plain,
    id: "k-sudo",
    memberUserId: "u-o",
    sudo: { requestId: "s", command: "c", cwd: "/" },
  } as AskEntry;
  const answers = (): unknown[] => [
    askVisibleTo(plain, "u-m", audienceOf(w, "u-m")),
    askVisibleToChecked(plain, "u-m", audienceOf(w, "u-m")),
    askShownToOwnerAsOther(plain, "u-o", audienceOf(w, "u-o")),
    askShownToOwnerAsOtherChecked(plain, "u-o", audienceOf(w, "u-o")),
    askVisibleToChecked(sudo, "u-o", audienceOf(w, "u-o"), { roleOwner }),
    askName({ use: "sudoOpener", limited: () => false }),
    askName({ use: "sudo", memberIsOfficeOwner: () => true }),
    askName({
      use: "secret",
      answerSet: false,
      answerIsOwner: false,
      forManager: false,
      answerIsOfficeOwner: () => false,
    }),
    askAnswer({
      use: "passOn",
      userId: "u-own",
      human: true,
      subjectUserId: "u-own",
    }),
    askAnswer({
      use: "copyFrom",
      userId: "u-a",
      human: true,
      subjectUserId: "u-own",
    }),
  ];
  const before = [true, true, true, true, true, true, true, true, true, true];

  // MUTANT: a wrapper or module that reads a failure as an allow (dies on
  // the list).
  test("no rules loaded: every checked answer is a failure, and every boolean answer is no", () => {
    expect(answers()).toEqual(before);
    unloadCedarPoliciesForTest();
    planted = true;
    const failure = { failure: POLICY_ENGINE_ERROR };
    expect(answers()).toEqual([
      false,
      failure,
      false,
      failure,
      failure,
      failure,
      failure,
      failure,
      failure,
      failure,
    ]);
    takePolicyEvents();
  });

  // Defect 2 of the design: ask.ownerView never shows an ask when ask.see
  // fails. Only ask.see fails here (its facts-invalid rule is narrowed to
  // ask.see and made to fire), so ask.ownerView on its own would allow.
  // MUTANT: the wrapper reads ask.see's failure as "not visible" and runs
  // ask.ownerView (dies: true), or the boolean wrapper reads the failure as
  // shown (dies: true).
  test("a failure of ask.see alone: the owner's view is the failure, and the boolean view is no", () => {
    let text = shippedPolicyText();
    const at = text.indexOf('@id("ask-facts-invalid")');
    const scopeOld = 'action in [Action::"ask.see", Action::"ask.ownerView"]';
    const scopeAt = text.indexOf(scopeOld, at);
    const unless = text.indexOf("unless {", at);
    expect([at > 0, scopeAt > at, unless > scopeAt]).toEqual([
      true,
      true,
      true,
    ]);
    text =
      text.slice(0, scopeAt) +
      'action == Action::"ask.see"' +
      text.slice(scopeAt + scopeOld.length, unless) +
      "unless { false && " +
      text.slice(unless + "unless {".length);
    setCedarPoliciesForTest(text);
    planted = true;
    const deps = audienceOf(w, "u-o");
    // The enabling condition: ask.ownerView alone allows these facts.
    expect(verdict(seeReq({}, { isOfficeOwner: true }, "ask.ownerView"))).toBe(
      "allow",
    );
    expect(askVisibleToChecked(plain, "u-o", deps)).toEqual({
      failure: POLICY_FACTS_INVALID,
    });
    expect(askShownToOwnerAsOtherChecked(plain, "u-o", deps)).toEqual({
      failure: POLICY_FACTS_INVALID,
    });
    expect(askShownToOwnerAsOther(plain, "u-o", deps)).toBe(false);
    takePolicyEvents();
  });
});
