// member.change on a real office (task 00d83732 slice 22): invites.revoke and
// sessions.revoke (the inviteOwnerOrSelf and sessionOwnerOrSelf
// preconditions) and users.update (a role, a pack or room grants) decide
// through member.change, with the decision counts of the design (1 per
// precondition; 0, 1 or 2 per users.update), the same answers as before the
// switch, and a 500 with nothing written on a failure of the policy core.
// Then the step asks that name a member for the same change: the create's
// verdict and the route's answer agree. The grids are
// server/policy/members.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";

import { startTestServer, type TestServer } from "./harness.ts";
import * as auth from "../auth.ts";
import {
  acceptInvite,
  INVITE_TTL_MS,
  listActiveSessionsForUserId,
  listOwnerInvitesForUserId,
  mintInvite,
} from "../auth.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserById, getUserByName } from "../users.ts";
import {
  onDecision,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
} from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";

interface Res {
  status: number;
  code: string | undefined;
}

// Who calls: a session (raw id) or a bearer token.
type Caller = { session: string } | { bearer: string };

describe("member.change on a real office", () => {
  let srv: TestServer;
  let room = "";
  const ids: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  // Tokens of Morgan's: a plain agent (it also asks the step asks), a
  // Privileged agent and an API token.
  let asker = "";
  let askerToken = "";
  let privileged = "";
  let apiToken = "";

  const read = async (res: Response): Promise<Res> => {
    const text = await res.text();
    const body: { error?: { code?: string } } = text ? JSON.parse(text) : {};
    return { status: res.status, code: body.error?.code };
  };

  const call = async (
    who: Caller,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Res> => {
    const headers: Record<string, string> =
      body === undefined ? {} : { "Content-Type": "application/json" };
    if ("bearer" in who) headers.Authorization = `Bearer ${who.bearer}`;
    return read(
      await srv.http(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...("session" in who ? { rawSessionId: who.session } : {}),
      }),
    );
  };
  const as = (name: string): Caller => ({ session: sessions[name] });

  // A new outstanding link bound to the member, and its prefix.
  const newInvite = async (userId: string): Promise<string> => {
    const mint = await mintInvite({
      userId,
      createdBy: null,
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!mint.ok) throw new Error(mint.error);
    return mint.invite.tokenPrefix;
  };
  // A new live session of the member, and its prefix.
  const newSession = async (userId: string): Promise<string> => {
    const before = new Set(
      listActiveSessionsForUserId(userId).map((s) => s.sessionPrefix),
    );
    const mint = await mintInvite({
      userId,
      createdBy: null,
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!mint.ok) throw new Error(mint.error);
    const acc = await acceptInvite(mint.rawToken, { userAgent: "test" });
    if (!acc.ok) throw new Error(acc.error);
    const made = listActiveSessionsForUserId(userId)
      .map((s) => s.sessionPrefix)
      .filter((p) => !before.has(p));
    expect(made.length).toBe(1);
    return made[0];
  };
  const hasInvite = (userId: string, prefix: string) =>
    listOwnerInvitesForUserId(userId).some((i) => i.tokenPrefix === prefix);
  const hasSession = (userId: string, prefix: string) =>
    listActiveSessionsForUserId(userId).some((s) => s.sessionPrefix === prefix);

  // The member.change uses decided while fn runs, in order.
  const asked = async <T>(fn: () => Promise<T>): Promise<[T, string[]]> => {
    const seen: string[] = [];
    const off = onDecision((r) => {
      if (r.action === "member.change") seen.push(r.resource.use);
    });
    try {
      return [await fn(), seen];
    } finally {
      off();
    }
  };

  beforeAll(async () => {
    srv = await startTestServer();
    sessions.Morgan = (await srv.seedOwner("Morgan")).rawSessionId;
    for (const name of ["Casey", "Dana"])
      sessions[name] = (await srv.seedMember(name)).rawSessionId;
    for (const name of ["Morgan", "Casey", "Dana"])
      ids[name] = getUserByName(name)!.id;
    room = srv.agentManager.getRooms()[0].id;
    // Casey shares the room with Morgan's agent, so it may ask her.
    expect(
      (
        await call(as("Morgan"), "PUT", "/api/users/Casey/access", {
          allowedRooms: [room],
        })
      ).status,
    ).toBe(200);
    const spawn = async (name: string) => {
      const a = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        room,
        undefined,
        undefined,
        undefined,
        "Morgan",
        "claude",
        undefined,
        ids.Morgan,
      );
      if (!a) throw new Error(`spawn ${name} failed`);
      return a.id;
    };
    asker = await spawn("Asker");
    askerToken = getAgentTokenRaw(asker)!;
    const p = await spawn("Proxy");
    await srv.agentManager.setPrivileged(p, true);
    privileged = getAgentTokenRaw(p)!;
    const minted = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Token", expiresInDays: 30 }),
      rawSessionId: sessions.Morgan,
    });
    expect(minted.status).toBe(201);
    apiToken = ((await minted.json()) as { token: string }).token;
  }, 30_000);

  afterAll(async () => {
    await srv?.stop();
  });

  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  // MUTANT: a precondition that decides in TS (no decision), reads the
  // list for an office owner, or gives a missing prefix another answer than
  // a foreign one.
  test("invites.revoke and sessions.revoke: an owner any, a member only their own, one decision, no list read for an owner", async () => {
    const got: [
      string,
      number,
      string | undefined,
      boolean,
      string[],
      number,
    ][] = [];
    const run = async (
      name: string,
      who: string,
      path: string,
      gone: () => boolean,
      list: "listOwnerInvitesForUserId" | "listActiveSessionsForUserId",
    ) => {
      const spy = spyOn(auth, list);
      try {
        const [r, uses] = await asked(() => call(as(who), "DELETE", path));
        got.push([name, r.status, r.code, gone(), uses, spy.mock.calls.length]);
      } finally {
        spy.mockRestore();
      }
    };
    for (const [kind, make, has, list, base] of [
      [
        "invite",
        newInvite,
        hasInvite,
        "listOwnerInvitesForUserId",
        "/api/invites/",
      ],
      [
        "session",
        newSession,
        hasSession,
        "listActiveSessionsForUserId",
        "/api/sessions/",
      ],
    ] as const) {
      // A new link replaces the member's outstanding one, so each is made
      // just before its use.
      const dana = await make(ids.Dana);
      await run(
        `${kind} casey foreign`,
        "Casey",
        base + dana,
        () => !has(ids.Dana, dana),
        list,
      );
      await run(
        `${kind} casey missing`,
        "Casey",
        `${base}zzzzzzzz`,
        () => false,
        list,
      );
      const caseys = await make(ids.Casey);
      await run(
        `${kind} casey own`,
        "Casey",
        base + caseys,
        () => !has(ids.Casey, caseys),
        list,
      );
      await run(
        `${kind} morgan other`,
        "Morgan",
        base + dana,
        () => !has(ids.Dana, dana),
        list,
      );
    }
    // A member's refused call reads the list (own); an owner's is the next
    // test.
    const shape = got.map(([name, status, code, gone, uses, reads]) => [
      name,
      status < 300 ? "ok" : `${status} ${code}`,
      gone,
      uses,
      name.includes("casey") ? reads > 0 : "-",
    ]);
    expect(shape).toEqual([
      ["invite casey foreign", "403 forbidden", false, ["invite-revoke"], true],
      ["invite casey missing", "403 forbidden", false, ["invite-revoke"], true],
      ["invite casey own", "ok", true, ["invite-revoke"], true],
      ["invite morgan other", "ok", true, ["invite-revoke"], "-"],
      [
        "session casey foreign",
        "403 forbidden",
        false,
        ["session-revoke"],
        true,
      ],
      [
        "session casey missing",
        "403 forbidden",
        false,
        ["session-revoke"],
        true,
      ],
      ["session casey own", "ok", true, ["session-revoke"], true],
      ["session morgan other", "ok", true, ["session-revoke"], "-"],
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: the owner's list read eagerly (dies on the count below).
  test("an office owner's revoke reads no list: a missing prefix passes the precondition and the revoke answers", async () => {
    const rows = [];
    for (const [path, list] of [
      ["/api/invites/zzzzzzzz", "listOwnerInvitesForUserId"],
      ["/api/sessions/zzzzzzzz", "listActiveSessionsForUserId"],
    ] as const) {
      const spy = spyOn(auth, list);
      try {
        const [r, uses] = await asked(() => call(as("Morgan"), "DELETE", path));
        rows.push([path, r.status, uses, spy.mock.calls.length]);
      } finally {
        spy.mockRestore();
      }
    }
    // Past the precondition, the revoke itself finds nothing: 404.
    expect(rows).toEqual([
      ["/api/invites/zzzzzzzz", 404, ["invite-revoke"], 0],
      ["/api/sessions/zzzzzzzz", 404, ["session-revoke"], 0],
    ]);
  });

  // MUTANT: "access" asked after a "role" deny, or without a pack or rooms;
  // "role" asked with no role; a caller's scope or role read wrong.
  test("users.update asks role, then access, only for the fields it changes, with the old answers for each caller", async () => {
    const dana = getUserById(ids.Dana)!;
    const casey = getUserById(ids.Casey)!;
    const rows: [string, string, string, string[]][] = [];
    const callers: [string, Caller][] = [
      ["morgan", as("Morgan")],
      ["casey", as("Casey")],
      ["privileged agent", { bearer: privileged }],
      ["agent", { bearer: askerToken }],
      ["api token", { bearer: apiToken }],
    ];
    for (const [who, caller] of callers) {
      // Casey edits her own record (the page lets her); the others Dana's.
      const target = who === "casey" ? casey : dana;
      for (const [what, body] of [
        ["role", { role: target.role }],
        ["rooms", { allowedRooms: [...target.allowedRooms] }],
        ["pack", { pack: target.pack ?? null }],
        [
          "role+rooms",
          { role: target.role, allowedRooms: [...target.allowedRooms] },
        ],
        ["avatar", { avatarColor: target.avatarColor }],
      ] as const) {
        const [r, uses] = await asked(() =>
          call(caller, "PATCH", `/api/users/${target.name}`, body),
        );
        rows.push([
          who,
          what,
          r.status < 300 ? "ok" : `${r.status} ${r.code}`,
          uses,
        ]);
      }
    }
    // No field changed: every write is a no-op.
    expect([
      getUserById(ids.Dana)!.role,
      getUserById(ids.Dana)!.allowedRooms,
    ]).toEqual([dana.role, dana.allowedRooms]);
    expect(rows).toEqual([
      ["morgan", "role", "ok", ["role"]],
      ["morgan", "rooms", "ok", ["access"]],
      ["morgan", "pack", "ok", ["access"]],
      ["morgan", "role+rooms", "ok", ["role", "access"]],
      ["morgan", "avatar", "ok", []],
      ["casey", "role", "403 forbidden", ["role"]],
      ["casey", "rooms", "403 forbidden", ["access"]],
      ["casey", "pack", "403 forbidden", ["access"]],
      ["casey", "role+rooms", "403 forbidden", ["role"]],
      ["casey", "avatar", "ok", []],
      // A non-human caller never reaches the check: the handler or the
      // route guard refuses it first (the userScope term is checked by the
      // unit grid).
      ...["privileged agent", "agent", "api token"].flatMap((who) =>
        ["role", "rooms", "pack", "role+rooms", "avatar"].map(
          (what): [string, string, string, string[]] => [
            who,
            what,
            "403 forbidden",
            [],
          ],
        ),
      ),
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("users.setInstructions calls the same update with no role, pack or rooms: no decision", async () => {
    const version = (
      (await (
        await srv.http("/api/users/Dana/instructions", {
          rawSessionId: sessions.Morgan,
        })
      ).json()) as { version: string }
    ).version;
    const [r, uses] = await asked(() =>
      call(as("Morgan"), "PUT", "/api/users/Dana/instructions", {
        instructions: "Be brief.",
        version,
      }),
    );
    expect([r.status, uses]).toEqual([200, []]);
  });

  // MUTANT: a failure read as allowed (the revoke or the write runs) or as
  // refused (403).
  test("a failure of the policy core at each site answers 500 with its code, and nothing is revoked or written", async () => {
    const F = POLICY_FACTS_INVALID;
    const rows: unknown[] = [];
    const planted = async (use: string, fn: () => Promise<unknown[]>) => {
      plantFactsInvalid(POLICY_IDS.memberFactsInvalid, use);
      rows.push(...(await fn()));
      const events = takePolicyEvents();
      expect([use, events.length > 0]).toEqual([use, true]);
      restorePlantedPolicies();
    };
    await planted("invite-revoke", async () => {
      const own = await newInvite(ids.Casey);
      const other = await newInvite(ids.Dana);
      const a = await call(as("Casey"), "DELETE", `/api/invites/${own}`);
      const b = await call(as("Morgan"), "DELETE", `/api/invites/${other}`);
      return [
        ["invite casey own", a.status, a.code, hasInvite(ids.Casey, own)],
        ["invite morgan other", b.status, b.code, hasInvite(ids.Dana, other)],
      ];
    });
    await planted("session-revoke", async () => {
      const own = await newSession(ids.Casey);
      const other = await newSession(ids.Dana);
      const a = await call(as("Casey"), "DELETE", `/api/sessions/${own}`);
      const b = await call(as("Morgan"), "DELETE", `/api/sessions/${other}`);
      return [
        ["session casey own", a.status, a.code, hasSession(ids.Casey, own)],
        ["session morgan other", b.status, b.code, hasSession(ids.Dana, other)],
      ];
    });
    await planted("role", async () => {
      const a = await call(as("Morgan"), "PATCH", "/api/users/Dana", {
        role: "owner",
      });
      // The other use still decides: an access change alone passes.
      const b = await call(as("Morgan"), "PATCH", "/api/users/Dana", {
        allowedRooms: [],
      });
      return [
        ["role", a.status, a.code, getUserById(ids.Dana)!.role],
        ["role: rooms only", b.status, b.code, null],
      ];
    });
    await planted("access", async () => {
      const a = await call(as("Morgan"), "PATCH", "/api/users/Dana", {
        allowedRooms: [room],
      });
      const b = await call(as("Morgan"), "PATCH", "/api/users/Dana", {
        role: "owner",
        allowedRooms: [room],
      });
      return [
        ["access", a.status, a.code, getUserById(ids.Dana)!.allowedRooms],
        [
          "access with a role",
          b.status,
          b.code,
          [getUserById(ids.Dana)!.role, getUserById(ids.Dana)!.allowedRooms],
        ],
      ];
    });
    expect(rows).toEqual([
      ["invite casey own", 500, F, true],
      ["invite morgan other", 500, F, true],
      ["session casey own", 500, F, true],
      ["session morgan other", 500, F, true],
      ["role", 500, F, "member"],
      ["role: rooms only", 200, undefined, null],
      ["access", 500, F, []],
      ["access with a role", 500, F, ["member", []]],
    ]);
  });

  // The step asks that name a member for the same change (D4): for an
  // office owner and a member, each naming themself and another member,
  // the create's who-may verdict (not 403 member_not_allowed) equals the
  // route's answer (not 403) when that member does it themself.
  // MUTANT: a site that answers differently from step.name or the
  // users.setAccess guard (dies on the agreement).
  test("the step asks' create and the routes agree on who may", async () => {
    const PACK = { areas: { tasks: "read" }, agentCeiling: "office" };
    const rows: [string, string, string, boolean, boolean][] = [];
    for (const actor of ["Morgan", "Casey"])
      for (const target of [actor, "Dana"]) {
        const t = getUserById(ids[target])!;
        const tid = ids[target];
        const cases: [
          string,
          () => Promise<Record<string, unknown>>,
          () => Promise<Res>,
        ][] = [
          [
            "session-revoke",
            async () => ({
              kind: "session-revoke",
              username: target,
              sessionPrefix: await newSession(tid),
            }),
            async () =>
              call(
                as(actor),
                "DELETE",
                `/api/sessions/${await newSession(tid)}`,
              ),
          ],
          [
            "member-sessions",
            async () => ({ kind: "member-sessions", username: target }),
            async () =>
              call(
                as(actor),
                "DELETE",
                `/api/sessions/${await newSession(tid)}`,
              ),
          ],
          [
            "sign-in-links-revoke",
            async () => {
              await newInvite(tid);
              return { kind: "sign-in-links-revoke", username: target };
            },
            async () =>
              call(as(actor), "DELETE", `/api/invites/${await newInvite(tid)}`),
          ],
          [
            "member-role",
            async () => ({
              kind: "member-role",
              username: target,
              role: t.role === "owner" ? "member" : "owner",
            }),
            async () =>
              call(as(actor), "PATCH", `/api/users/${target}`, {
                role: t.role,
              }),
          ],
          [
            "member-pack",
            async () => ({ kind: "member-pack", username: target, pack: PACK }),
            async () =>
              call(as(actor), "PUT", `/api/users/${target}/access`, {
                allowedRooms: [...t.allowedRooms],
                pack: t.pack ?? null,
              }),
          ],
          [
            "member-room",
            async () => ({
              kind: "member-room",
              username: target,
              roomId: room,
              grant: !t.allowedRooms.includes(room),
            }),
            async () =>
              call(as(actor), "PUT", `/api/users/${target}/access`, {
                allowedRooms: [...t.allowedRooms],
              }),
          ],
          // The page's own access edit, the twin of the two above.
          [
            "page access",
            async () => ({
              kind: "member-room",
              username: target,
              roomId: room,
              grant: !t.allowedRooms.includes(room),
            }),
            async () =>
              call(as(actor), "PATCH", `/api/users/${target}`, {
                allowedRooms: [...t.allowedRooms],
              }),
          ],
        ];
        for (const [kind, step, route] of cases) {
          const created = await call(
            { bearer: askerToken },
            "POST",
            `/api/agents/${asker}/asks`,
            {
              text: "Please do this step.",
              step: await step(),
              member: actor,
            },
          );
          const routed = await route();
          rows.push([
            kind,
            actor,
            target === actor ? "self" : "other",
            !(created.status === 403 && created.code === "member_not_allowed"),
            routed.status !== 403,
          ]);
        }
      }
    const disagree = rows.filter(([, , , c, r]) => c !== r);
    expect(disagree).toEqual([]);
    // The who-may table itself: an owner may every change; a member only
    // revoke their own links and sessions.
    expect(
      rows.map(([kind, actor, target, c]) => `${kind} ${actor} ${target} ${c}`),
    ).toEqual(
      rows.map(
        ([kind, actor, target]) =>
          `${kind} ${actor} ${target} ${
            actor === "Morgan" ||
            (target === "self" &&
              [
                "session-revoke",
                "member-sessions",
                "sign-in-links-revoke",
              ].includes(kind))
          }`,
      ),
    );
    takePolicyEvents();
  });
});
