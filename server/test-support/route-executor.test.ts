// Phase 3a - executor pipeline contract. Exercises authorize -> preconditions ->
// idempotency(handler) -> render in isolation with fake routes/identities/deps
// (no server boot, no managers). Zero LLM.

import { describe, it, expect, spyOn } from "bun:test";
import {
  executeRoute,
  ok,
  created,
  noContent,
  fail,
  memberIdOf,
  agentIdOf,
  safeIdOf,
  optionalSafeIdOf,
  type ExecutorDeps,
  type RefusedCall,
  type RouteHandler,
  type PreconditionFn,
} from "../routes/executor.ts";
import type {
  RouteDef,
  RouteAuth,
  RoutePrecondition,
} from "../routes/table.ts";
import type { RouteMatch } from "../routes/match.ts";
import { defineRoute } from "../routes/route-def.ts";
import type { GuardDeps } from "../identity/guards.ts";
import type { GuardId } from "../policy/route-guard.ts";
import { onDecision } from "../policy/core.ts";
import type {
  ApiTokenLimits,
  RouteTokenArea,
} from "../../shared/api-token-limits.ts";
import { type Capability, type Identity } from "../identity/index.ts";
import { createIdempotencyCache } from "../transport/idempotency.ts";
import type { AuditWrite } from "../audit-store.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
} from "../policy/capabilities.ts";

// --- Fakes ------------------------------------------------------------------
const NOOP_GUARD_DEPS: GuardDeps = {
  hasRoomAccess: () => true,
  roomIdForAgent: () => null,
  userIdForUsername: () => null,
  cronjobCreatorUserId: () => null,
  cronjobCreatorAgentId: () => null,
  agentSpawnerAgentId: () => null,
  appOwnerUserId: () => null,
  webhookOwnerUserId: () => null,
  webhookCreatorAgentId: () => null,
  isOfficeOwnerUserId: () => false,
  agentManagerUserId: () => null,
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  roomExists: () => false,
  cronRunVisibleTo: () => false,
  apiTokenHeardFrom: () => false,
};

function userIdentity(role: "owner" | "member"): Identity {
  return {
    scope: "user",
    userId: "u1",
    role,
    capabilities: userCapabilities(),
  };
}
function agentIdentity(): Identity {
  return {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(false),
  };
}

function route(
  opId: string,
  method: RouteDef["method"],
  path: string,
  auth: RouteAuth,
  preconditions?: RoutePrecondition[],
): RouteDef {
  return { opId, method, path, auth, emits: [], preconditions };
}

function capAuth(cap: Capability, guard: GuardId = "authenticated"): RouteAuth {
  return { kind: "capability", requiredCapability: cap, guard };
}

// `auditRows` holds what the executor handed the audit store.
function makeDeps(
  handlers: Record<string, RouteHandler>,
  preconditions: Record<string, PreconditionFn> = {},
  guardDeps: GuardDeps = NOOP_GUARD_DEPS,
): ExecutorDeps & { auditRows: AuditWrite[] } {
  const auditRows: AuditWrite[] = [];
  return {
    auditRows,
    audit: {
      actor: () => ({ kind: "member", id: "u1", name: "Member" }),
      write: (row) => {
        auditRows.push(row);
      },
    },
    guardDeps,
    idempotency: createIdempotencyCache(),
    handlers: new Map(Object.entries(handlers)),
    preconditions: new Map(
      Object.entries(preconditions) as [RoutePrecondition, PreconditionFn][],
    ),
  };
}

function req(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(`http://test${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function match(r: RouteDef, params: Record<string, string> = {}): RouteMatch {
  return { route: r, params };
}

// --- Authorization ----------------------------------------------------------
describe("executor: authorization", () => {
  it("403s a missing capability or a guard denial WITHOUT running the handler", async () => {
    // An AGENT identity lacks agent:manage (stage 1); officeOwner refuses a
    // member who holds office:admin (stage 2).
    const cases: [RouteAuth, Identity][] = [
      [capAuth("agent:manage"), agentIdentity()],
      [capAuth("office:admin", "officeOwner"), userIdentity("member")],
    ];
    for (const [auth, identity] of cases) {
      let ran = false;
      const r = route("a.spawn", "POST", "/api/x", auth);
      const deps = makeDeps({
        "a.spawn": () => {
          ran = true;
          return noContent();
        },
      });
      const res = await executeRoute(
        match(r),
        req("POST", "/api/x", {}),
        identity,
        deps,
        { resolveAgain: () => identity },
      );
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("forbidden");
      expect(ran).toBe(false);
    }
  });
});

// Task f02fee1f: the office hears each refusal of a real call, with the
// identity that was judged. The refused calls here lack a capability.
describe("executor: onRefused", () => {
  const manage = (r: Partial<RouteDef> = {}): RouteDef => ({
    ...route("a.manage", "POST", "/api/x", capAuth("agent:manage")),
    ...r,
  });
  const run = async (
    r: RouteDef,
    request: Request,
    // The identity at each read of the credential, the last one repeated.
    identities: Identity[],
    handler: RouteHandler,
    onRefused?: (call: RefusedCall) => void,
  ) => {
    const heard: RefusedCall[] = [];
    let reads = 0;
    const res = await executeRoute(
      match(r, { id: "x1" }),
      request,
      identities[0],
      {
        ...makeDeps({ "a.manage": handler }),
        onRefused: (call) => {
          heard.push(call);
          onRefused?.(call);
        },
      },
      {
        resolveAgain: () =>
          identities[Math.min(reads++, identities.length - 1)],
      },
    );
    return { heard, status: res.status, body: await res.text() };
  };
  const allowed = userIdentity("owner");
  const lowered = agentIdentity();

  it("hears a call refused at the start once, with its route, params and answer; an allowed call never", async () => {
    const r = manage();
    const no = await run(r, req("POST", "/api/x", {}), [lowered], () =>
      noContent(),
    );
    expect(no.status).toBe(403);
    expect(no.heard).toHaveLength(1);
    expect(no.heard[0]).toMatchObject({
      route: { opId: "a.manage" },
      params: { id: "x1" },
      refusal: { kind: "error", status: 403, code: "forbidden" },
    });
    expect(no.heard[0].identity).toBe(lowered);
    const yes = await run(r, req("POST", "/api/x", {}), [allowed], () =>
      noContent(),
    );
    expect({ status: yes.status, heard: yes.heard.length }).toEqual({
      status: 204,
      heard: 0,
    });
  });

  it("hears a call that the handler's own later check refuses, with the identity of that check", async () => {
    const { heard, status } = await run(
      manage(),
      req("POST", "/api/x", {}),
      [allowed, lowered],
      (ctx) => {
        const again = ctx.authorizeAgain!();
        return "refusal" in again ? again.refusal : noContent();
      },
    );
    expect(status).toBe(403);
    expect(heard).toHaveLength(1);
    expect(heard[0].identity).toBe(lowered);
  });

  it("hears a call refused at the end of an uploaded body", async () => {
    const form = new FormData();
    form.set("note", "hello");
    const { heard, status } = await run(
      manage(),
      new Request("http://test/api/x", { method: "POST", body: form }),
      [allowed, lowered],
      async (ctx) => {
        await ctx.req.formData();
        return noContent();
      },
    );
    expect(status).toBe(403);
    expect(heard).toHaveLength(1);
    expect(heard[0].identity).toBe(lowered);
  });

  it("a listener that throws changes no answer", async () => {
    const r = manage();
    const send = () => req("POST", "/api/x", {});
    const plain = await run(r, send(), [lowered], () => noContent());
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const thrown = await run(
        r,
        send(),
        [lowered],
        () => noContent(),
        () => {
          throw new Error("notice failed");
        },
      );
      expect(thrown.heard).toHaveLength(1);
      expect({ status: thrown.status, body: thrown.body }).toEqual({
        status: plain.status,
        body: plain.body,
      });
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});

// --- Member routes ----------------------------------------------------------
// Slice 10 of task 00d83732: a route with `member: true` acts for the
// caller's member. Its guard admits only a caller with a user id (the route
// table test in server/policy/route-guard.test.ts), so a null here is a bug:
// the executor answers 500 internal and never runs the handler. A handler that
// reads the member on a route that did not declare one fails the same way.
describe("executor: a member route", () => {
  // The guard "authenticated" admits a caller with no user id: here it
  // stands in for a guard bug.
  const memberAuth: RouteAuth = {
    kind: "capability",
    requiredCapability: "task:read",
    guard: "authenticated",
    member: true,
  };
  // An agent with no manager: the guard rows allow it (a user session with
  // no user id is facts-invalid at the guard and never reaches the executor).
  const noUser: Identity = { ...agentIdentity(), userId: null };

  it("hands the handler the caller's member", async () => {
    const r = route("m.get", "GET", "/api/m", memberAuth);
    const deps = makeDeps({ "m.get": (ctx) => ok({ me: memberIdOf(ctx) }) });
    const res = await executeRoute(
      match(r),
      req("GET", "/api/m"),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ me: "u1" });
  });

  // MUTANT: the executor sets no member check (the handler runs, or reads
  // undefined as the member).
  it("answers 500 internal for a caller with no user id, and the handler does not run", async () => {
    let ran = false;
    const r = route("m.get", "GET", "/api/m", memberAuth);
    const deps = makeDeps({
      "m.get": () => {
        ran = true;
        return noContent();
      },
    });
    // The guard admits this caller: without `member` the handler runs.
    const plain = route("m.get", "GET", "/api/m", {
      ...memberAuth,
      member: undefined,
    });
    const admitted = await executeRoute(
      match(plain),
      req("GET", "/api/m"),
      noUser,
      deps,
      { resolveAgain: () => noUser },
    );
    expect(admitted.status).toBe(204);
    expect(ran).toBe(true);
    ran = false;
    const spy = spyOn(console, "error").mockImplementation(() => {});
    let res: Response;
    try {
      res = await executeRoute(match(r), req("GET", "/api/m"), noUser, deps, {
        resolveAgain: () => noUser,
      });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal");
    expect(ran).toBe(false);
  });

  // MUTANT: memberIdOf falls back to identity.userId on a route that did not
  // declare a member.
  it("answers 500 internal when a handler reads the member of a route that declares none", async () => {
    const r = route("m.get", "GET", "/api/m", capAuth("task:read"));
    const deps = makeDeps({ "m.get": (ctx) => ok({ me: memberIdOf(ctx) }) });
    const spy = spyOn(console, "error").mockImplementation(() => {});
    let res: Response;
    try {
      res = await executeRoute(
        match(r),
        req("GET", "/api/m"),
        userIdentity("member"),
        deps,
        { resolveAgain: () => userIdentity("member") },
      );
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal");
  });
});

// --- Agent routes -----------------------------------------------------------
// Slice 11 of task 00d83732: a route with `agent: true` acts for the calling
// agent itself. Its guard admits only an agent with an id (the route table
// test in server/policy/route-guard.test.ts), so any other caller here is a
// bug: the executor answers 500 internal and never runs the handler. A
// handler that reads the agent on a route that did not declare one fails the
// same way.
describe("executor: an agent route", () => {
  // The guard "authenticated" admits a user session: here it stands in for
  // a guard bug.
  const agentAuth: RouteAuth = {
    kind: "capability",
    requiredCapability: "task:read",
    guard: "authenticated",
    agent: true,
  };

  it("hands the handler the calling agent", async () => {
    const r = route("a.get", "GET", "/api/a", agentAuth);
    const deps = makeDeps({ "a.get": (ctx) => ok({ me: agentIdOf(ctx) }) });
    const res = await executeRoute(
      match(r),
      req("GET", "/api/a"),
      agentIdentity(),
      deps,
      { resolveAgain: () => agentIdentity() },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ me: "a1" });
  });

  // MUTANT: the executor sets no agent check (the handler runs).
  it("answers 500 internal for a caller that is not an agent, and the handler does not run", async () => {
    let ran = false;
    const deps = makeDeps({
      "a.get": () => {
        ran = true;
        return noContent();
      },
    });
    // The guard admits this caller: without `agent` the handler runs.
    const plain = route("a.get", "GET", "/api/a", {
      ...agentAuth,
      agent: undefined,
    });
    const admitted = await executeRoute(
      match(plain),
      req("GET", "/api/a"),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(admitted.status).toBe(204);
    expect(ran).toBe(true);
    ran = false;
    const r = route("a.get", "GET", "/api/a", agentAuth);
    const spy = spyOn(console, "error").mockImplementation(() => {});
    let res: Response;
    try {
      res = await executeRoute(
        match(r),
        req("GET", "/api/a"),
        userIdentity("member"),
        deps,
        { resolveAgain: () => userIdentity("member") },
      );
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal");
    expect(ran).toBe(false);
  });

  // MUTANT: agentIdOf falls back to identity.agentId on a route that did not
  // declare an agent.
  it("answers 500 internal when a handler reads the agent of a route that declares none", async () => {
    const r = route("a.get", "GET", "/api/a", capAuth("task:read"));
    const deps = makeDeps({ "a.get": (ctx) => ok({ me: agentIdOf(ctx) }) });
    const spy = spyOn(console, "error").mockImplementation(() => {});
    let res: Response;
    try {
      res = await executeRoute(
        match(r),
        req("GET", "/api/a"),
        agentIdentity(),
        deps,
        { resolveAgain: () => agentIdentity() },
      );
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal");
  });

  // MUTANT: one flag's branch shadows the other (an else, or one check for
  // both).
  it("a route that declares both hands the handler the member and the agent", async () => {
    const r = route("a.get", "GET", "/api/a", { ...agentAuth, member: true });
    const deps = makeDeps({
      "a.get": (ctx) => ok({ member: memberIdOf(ctx), agent: agentIdOf(ctx) }),
    });
    const res = await executeRoute(
      match(r),
      req("GET", "/api/a"),
      agentIdentity(),
      deps,
      { resolveAgain: () => agentIdentity() },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ member: "u1", agent: "a1" });
  });
});

// --- Result rendering -------------------------------------------------------
// --- Checked ids ------------------------------------------------------------
// RouteDef.safeIds: the executor checks the fields that name a file, after the
// authorization and before the preconditions and the handler. The handler gets
// the value that the executor checked, or does not run.
describe("executor: the checked ids of a row", () => {
  const GONE = { code: "gone", message: "no such thing" };
  const ROW: RouteDef = {
    opId: "x.read",
    method: "POST",
    path: "/api/x/:id",
    auth: capAuth("agent:converse"),
    emits: [],
    query: ["part", "other"],
    safeIds: {
      id: { in: "path", unknown: GONE },
      part: { in: "query", optional: true, unknown: GONE },
      item: { in: "body", unknown: GONE },
    },
  };
  // What the handler got, or null when it did not run.
  async function call(
    o: {
      row?: RouteDef;
      id?: string;
      search?: string;
      body?: unknown;
      identity?: Identity;
      handler?: RouteHandler;
      preconditions?: Record<string, PreconditionFn>;
    } = {},
  ) {
    const row = o.row ?? ROW;
    const identity = o.identity ?? userIdentity("member");
    let got: unknown = null;
    const res = await executeRoute(
      match(row, { id: o.id ?? "a-1" }),
      req(
        row.method,
        `/api/x/y${o.search ?? ""}`,
        row.method === "GET" ? undefined : "body" in o ? o.body : { item: "i" },
      ),
      identity,
      makeDeps(
        {
          "x.read":
            o.handler ??
            ((ctx) => {
              got = [
                safeIdOf(ctx, "id"),
                optionalSafeIdOf(ctx, "part"),
                safeIdOf(ctx, "item"),
              ];
              return noContent();
            }),
        },
        o.preconditions,
      ),
      { resolveAgain: () => identity },
    );
    const error =
      res.status === 204
        ? undefined
        : ((await res.json()) as { error: { code: string; message: string } })
            .error;
    return { status: res.status, error, got };
  }

  it("hands the handler each field as it was checked, and null for an optional one that is not there", async () => {
    expect(await call({ search: "?part=p.1" })).toEqual({
      status: 204,
      error: undefined,
      got: ["a-1", "p.1", "i"],
    });
    expect((await call()).got).toEqual(["a-1", null, "i"]);
  });

  it.each([
    ["path", { id: "../x" }],
    ["path, a dot folder", { id: ".." }],
    ["query", { search: "?part=..%2Fx" }],
    // Present and empty is no "none".
    ["empty query", { search: "?part=" }],
    ["query, the first of two", { search: "?part=..%2Fx&part=p" }],
    ["body", { body: { item: "a/b" } }],
  ])("a bad shape in the %s is the row's 404", async (_name, o) => {
    expect(await call(o)).toEqual({ status: 404, error: GONE, got: null });
  });

  it.each([
    ["no field", {}],
    ["empty text", { item: "" }],
    ["a number", { item: 7 }],
    ["null", { item: null }],
    ["a list", { item: ["i"] }],
    ["a body that is null", null],
    ["a body that is a list", ["i"]],
    ["a body that is text", "item"],
    ["no body", undefined],
  ])("a required body id: %s is 422 invalid_request", async (_name, body) => {
    const { status, error, got } = await call({ body });
    expect({ status, code: error?.code, got }).toEqual({
      status: 422,
      code: "invalid_request",
      got: null,
    });
  });

  it("an optional body id that is not there is null; one that is no text, or a body that is no object, is 422", async () => {
    const row: RouteDef = {
      ...ROW,
      safeIds: { item: { in: "body", optional: true, unknown: GONE } },
    };
    const seen: unknown[] = [];
    const handler: RouteHandler = (ctx) => {
      seen.push(optionalSafeIdOf(ctx, "item"));
      return noContent();
    };
    expect((await call({ row, handler, body: {} })).status).toBe(204);
    expect((await call({ row, handler, body: { item: "i" } })).status).toBe(
      204,
    );
    expect(seen).toEqual([null, "i"]);
    for (const body of [{ item: 7 }, { item: "" }, null, ["i"], "item"])
      expect([body, (await call({ row, handler, body })).status]).toEqual([
        body,
        422,
      ]);
    expect(await call({ row, handler, body: { item: ".." } })).toMatchObject({
      status: 404,
      error: GONE,
    });
    expect(seen).toHaveLength(2);
  });

  it("the guard answers first, and the preconditions come after", async () => {
    // An agent that the row's capability does not let in.
    const barred: RouteDef = { ...ROW, auth: capAuth("agent:manage") };
    expect(
      (await call({ row: barred, id: "../x", identity: agentIdentity() }))
        .status,
    ).toBe(403);
    let asked = 0;
    const row: RouteDef = { ...ROW, preconditions: ["sessionOwnerOrSelf"] };
    const preconditions = {
      sessionOwnerOrSelf: () => {
        asked++;
        return fail(409, "busy");
      },
    };
    expect((await call({ row, id: "../x", preconditions })).status).toBe(404);
    expect(asked).toBe(0);
    // The condition: with a good id the same row asks it.
    expect((await call({ row, preconditions })).status).toBe(409);
    expect(asked).toBe(1);
  });

  it.each([
    ["safeIdOf, a name the row does not declare", ROW, safeIdOf, "other"],
    [
      "optionalSafeIdOf, a name the row does not declare",
      ROW,
      optionalSafeIdOf,
      "other",
    ],
    ["safeIdOf, an optional field that is not there", ROW, safeIdOf, "part"],
    [
      "safeIdOf, a row with no checked ids",
      { ...ROW, safeIds: undefined },
      safeIdOf,
      "id",
    ],
  ] as const)("is a 500 internal: %s", async (_name, row, read, name) => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await call({
        row,
        handler: (ctx) => {
          read(ctx, name);
          return noContent();
        },
      });
      expect([res.status, res.error?.code]).toEqual([500, "internal"]);
      // The name is in the log for the one who wrote the handler.
      expect(JSON.stringify(error.mock.calls.map(String))).toContain(name);
    } finally {
      error.mockRestore();
    }
  });

  it.each([
    [
      "a path field that the path has not",
      { safeIds: { nope: { in: "path", unknown: GONE } } },
    ],
    [
      "an optional path field",
      { safeIds: { id: { in: "path", optional: true, unknown: GONE } } },
    ],
    [
      "a query field that `query` has not",
      { safeIds: { nope: { in: "query", unknown: GONE } } },
    ],
    [
      "a body field on a GET",
      { method: "GET", safeIds: { item: { in: "body", unknown: GONE } } },
    ],
    [
      "a body field on a binary route",
      { body: "binary", safeIds: { item: { in: "body", unknown: GONE } } },
    ],
  ] as [string, Partial<RouteDef>][])(
    "defineRoute refuses %s",
    (_name, wrong) => {
      // The condition: the row is good without the fault.
      expect(defineRoute({ ...ROW }).opId).toBe("x.read");
      expect(() => defineRoute({ ...ROW, ...wrong } as RouteDef)).toThrow();
    },
  );
});

describe("executor: result rendering", () => {
  it("error result -> {error:{code,message}} envelope with the status", async () => {
    const r = route("t.get", "GET", "/api/g", capAuth("task:read"));
    const deps = makeDeps({
      "t.get": () => fail(404, "not_found", "no such task"),
    });
    const res = await executeRoute(
      match(r),
      req("GET", "/api/g"),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "not_found", message: "no such task" },
    });
  });

  // A binary route (an image upload) reads the body itself, after
  // authorization: a refused caller's body is never read.
  it("a binary route refused by authorization never reads the body", async () => {
    const r: RouteDef = {
      ...route(
        "app.upload",
        "PUT",
        "/api/u",
        capAuth("app:write", "officeOwner"),
      ),
      body: "binary",
    };
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
          controller.close();
        },
        // highWaterMark 0: nothing is pulled until somebody reads.
      },
      { highWaterMark: 0 },
    );
    let ran = false;
    const deps = makeDeps({
      "app.upload": () => {
        ran = true;
        return ok({});
      },
    });
    const request = new Request("http://test/api/u", {
      method: "PUT",
      body: stream,
      // @ts-expect-error - Bun accepts duplex for a streamed request body.
      duplex: "half",
    });
    const res = await executeRoute(
      match(r),
      request,
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(pulled).toBe(0);
  });

  it("unparseable JSON body -> 400 before authorization", async () => {
    // An AGENT identity lacks agent:manage, so a valid body would 403.
    const r = route("a.spawn", "POST", "/api/c", capAuth("agent:manage"));
    const deps = makeDeps({ "a.spawn": () => created({}) });
    const bad = new Request("http://test/api/c", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await executeRoute(match(r), bad, agentIdentity(), deps, {
      resolveAgain: () => agentIdentity(),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_json");
  });
});

// --- Idempotency ------------------------------------------------------------
describe("executor: idempotency", () => {
  it("replays a same-key same-body mutation (handler runs once)", async () => {
    let calls = 0;
    const r = route("t.create", "POST", "/api/c", capAuth("task:write"));
    const deps = makeDeps({
      "t.create": () => {
        calls++;
        return created({ n: calls });
      },
    });
    const headers = { "Idempotency-Key": "k1" };
    const a = await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 1 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    const b = await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 1 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(calls).toBe(1);
    expect(a.headers.get("Idempotency-Replayed")).toBeNull();
    expect(b.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await a.json()).toEqual({ n: 1 });
    expect(await b.json()).toEqual({ n: 1 });
  });

  it("marks an in-flight collapsed 204 as replayed without marking fresh responses", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let calls = 0;
    const r = route("t.delete", "POST", "/api/d", capAuth("task:write"));
    const deps = makeDeps({
      "t.delete": async () => {
        calls++;
        entered();
        await pending;
        return noContent();
      },
    });
    const run = (key?: string) =>
      executeRoute(
        match(r),
        req("POST", "/api/d", {}, key ? { "Idempotency-Key": key } : {}),
        userIdentity("member"),
        deps,
        { resolveAgain: () => userIdentity("member") },
      );
    const first = run("collapse");
    await started;
    const second = run("collapse");
    release();
    const [fresh, replay] = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(fresh.status).toBe(204);
    expect(fresh.headers.get("Idempotency-Replayed")).toBeNull();
    expect(replay.status).toBe(204);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await run()).headers.get("Idempotency-Replayed")).toBeNull();
    expect(calls).toBe(2);
  });

  it("409s a same-key different-body mutation", async () => {
    const r = route("t.create", "POST", "/api/c", capAuth("task:write"));
    const deps = makeDeps({ "t.create": () => created({ ok: true }) });
    const headers = { "Idempotency-Key": "k1" };
    await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 1 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    const conflict = await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 2 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get("Idempotency-Replayed")).toBeNull();
    expect((await conflict.json()).error.code).toBe("idempotency_conflict");
  });

  it("does NOT cache a GET (no key read; handler runs each time)", async () => {
    let calls = 0;
    const r = route("t.list", "GET", "/api/l", capAuth("task:read"));
    const deps = makeDeps({
      "t.list": () => {
        calls++;
        return ok({ n: calls });
      },
    });
    const headers = { "Idempotency-Key": "k1" };
    await executeRoute(
      match(r),
      req("GET", "/api/l", undefined, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    await executeRoute(
      match(r),
      req("GET", "/api/l", undefined, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(calls).toBe(2);
  });

  // A `response` result holds a body that can be sent once (voice.speak streams
  // one, task 29f0c0b1), so there is nothing to replay: each call runs.
  it("runs the handler again for a `response` result, in sequence and in flight", async () => {
    let calls = 0;
    const r = route("t.stream", "POST", "/api/s", capAuth("task:write"));
    const deps = makeDeps({
      "t.stream": async () => {
        const n = ++calls;
        await Bun.sleep(5);
        return {
          kind: "response",
          response: new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode(`stream ${n}`));
                c.close();
              },
            }),
          ),
        };
      },
    });
    const run = async () => {
      const res = await executeRoute(
        match(r),
        req("POST", "/api/s", { x: 1 }, { "Idempotency-Key": "k1" }),
        userIdentity("member"),
        deps,
        { resolveAgain: () => userIdentity("member") },
      );
      return {
        status: res.status,
        replayed: res.headers.get("Idempotency-Replayed"),
        text: await res.text(),
      };
    };
    const answer = (n: number) => ({
      status: 200,
      replayed: null,
      text: `stream ${n}`,
    });
    expect(await run()).toEqual(answer(1));
    expect(await run()).toEqual(answer(2));
    const both = await Promise.all([run(), run()]);
    expect(both.sort((a, b) => a.text.localeCompare(b.text))).toEqual([
      answer(3),
      answer(4),
    ]);
  });

  it("does NOT cache a failure (error result re-runs on retry)", async () => {
    let calls = 0;
    const r = route("t.create", "POST", "/api/c", capAuth("task:write"));
    const deps = makeDeps({
      "t.create": () => {
        calls++;
        return calls === 1 ? fail(409, "stale") : created({ n: calls });
      },
    });
    const headers = { "Idempotency-Key": "k1" };
    const first = await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 1 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(first.status).toBe(409);
    const second = await executeRoute(
      match(r),
      req("POST", "/api/c", { x: 1 }, headers),
      userIdentity("member"),
      deps,
      { resolveAgain: () => userIdentity("member") },
    );
    expect(second.status).toBe(201);
    expect(calls).toBe(2);
  });
});

// --- Preconditions ----------------------------------------------------------
describe("executor: preconditions", () => {
  it("a rejecting precondition short-circuits before the handler", async () => {
    let ran = false;
    const r = route(
      "s.revoke",
      "DELETE",
      "/api/s/x",
      capAuth("session:manage"),
      ["sessionOwnerOrSelf"],
    );
    const deps = makeDeps(
      {
        "s.revoke": () => {
          ran = true;
          return noContent();
        },
      },
      { sessionOwnerOrSelf: () => fail(403, "forbidden") },
    );
    const res = await executeRoute(
      match(r, { sessionPrefix: "x" }),
      req("DELETE", "/api/s/x"),
      userIdentity("owner"),
      deps,
      { resolveAgain: () => userIdentity("owner") },
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden");
    expect(ran).toBe(false);
  });

  it("throws (fail-closed) when a declared precondition has no enforcer", async () => {
    const r = route(
      "s.revoke",
      "DELETE",
      "/api/s/x",
      capAuth("session:manage"),
      ["sessionOwnerOrSelf"],
    );
    const deps = makeDeps({ "s.revoke": () => noContent() }); // no precondition registered
    let threw: unknown = null;
    try {
      await executeRoute(
        match(r, { sessionPrefix: "x" }),
        req("DELETE", "/api/s/x"),
        userIdentity("owner"),
        deps,
        { resolveAgain: () => userIdentity("owner") },
      );
    } catch (e) {
      threw = e;
    }
    expect(String(threw)).toContain("no enforcer registered");
  });
});

describe("executor audit", () => {
  it("records only executed successful writes, with ids and field names but no values", async () => {
    const { resourceTargets } = await import("../routes/audit.ts");
    const r = route("test.write", "POST", "/api/x", capAuth("task:write"));
    r.audit = { owner: "executor", targets: resourceTargets };
    const deps = makeDeps({
      "test.write": (ctx) =>
        (ctx.body as { fail?: boolean }).fail
          ? fail(400, "bad")
          : created({ id: "new-id", secret: "response-secret" }),
    });
    const rows = deps.auditRows;
    const call = (body: unknown, key?: string) =>
      executeRoute(
        match(r),
        req("POST", "/api/x", body, key ? { "Idempotency-Key": key } : {}),
        userIdentity("owner"),
        deps,
        { resolveAgain: () => userIdentity("owner") },
      );
    expect((await call({ password: "request-secret" }, "same")).status).toBe(
      201,
    );
    expect(
      (await call({ password: "request-secret" }, "same")).headers.get(
        "Idempotency-Replayed",
      ),
    ).toBe("true");
    expect((await call({ password: "different" }, "same")).status).toBe(409);
    expect((await call({ fail: true })).status).toBe(400);
    expect(rows).toHaveLength(1);
    expect(rows[0].targets).toEqual(["new-id"]);
    expect(rows[0].fields).toEqual(["password"]);
    expect(JSON.stringify(rows)).not.toContain("request-secret");
    expect(JSON.stringify(rows)).not.toContain("response-secret");
    r.method = "GET";
    deps.handlers = new Map([["test.write", () => ok({ id: "read" })]]);
    await executeRoute(
      match(r),
      req("GET", "/api/x"),
      userIdentity("owner"),
      deps,
      { resolveAgain: () => userIdentity("owner") },
    );
    expect(rows).toHaveLength(1);
  });
  it("returns success after a generic audit insert fails", async () => {
    const { resourceTargets } = await import("../routes/audit.ts");
    const { spyOn } = await import("bun:test");
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = route("test.write", "POST", "/api/x", capAuth("task:write"));
      r.audit = { owner: "executor", targets: resourceTargets };
      const deps = makeDeps({ "test.write": () => noContent() });
      deps.audit = {
        actor: () => ({ kind: "member", id: "u", name: "Member" }),
        write: () => {
          throw new Error("disk full");
        },
      };
      expect(
        (
          await executeRoute(
            match(r),
            req("POST", "/api/x", {}),
            userIdentity("owner"),
            deps,
            { resolveAgain: () => userIdentity("owner") },
          )
        ).status,
      ).toBe(204);
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

it("inbox polling adds no audit row", async () => {
  const { API_ROUTES } = await import("../routes/table.ts");
  const r = API_ROUTES.find((r) => r.opId === "apiTokenInbox.drain")!;
  const deps = makeDeps({ [r.opId]: () => ok({ messages: [] }) });
  const identity: Identity = {
    scope: "api",
    userId: "owner",
    role: "owner",
    apiTokenId: "token",
    capabilities: apiCapabilities(),
  };
  expect(
    (
      await executeRoute(match(r), req("POST", r.path, {}), identity, deps, {
        resolveAgain: () => identity,
      })
    ).status,
  ).toBe(200);
  expect(deps.auditRows).toHaveLength(0);
});

// --- API token limits (task 23339bea) ---------------------------------------
describe("executor: API token limits", () => {
  function apiIdentity(limits?: ApiTokenLimits): Identity {
    return {
      scope: "api",
      userId: "u1",
      role: "member",
      apiTokenId: "pat-1",
      apiTokenName: "Laptop",
      capabilities: apiCapabilities(),
      ...(limits ? { apiTokenLimits: limits } : {}),
    };
  }

  // A tasks route whose guard and handler count their runs.
  function tasksRoute(
    method: "GET" | "POST",
    tokenArea: RouteTokenArea | undefined,
  ) {
    const runs = { guard: 0, handler: 0 };
    const r: RouteDef = {
      ...route(
        "t.op",
        method,
        "/api/t",
        capAuth(
          method === "GET" ? "task:read" : "task:write",
          "operationalAuthenticated",
        ),
      ),
      ...(tokenArea ? { tokenArea } : {}),
    };
    const deps = makeDeps({
      "t.op": () => {
        runs.handler++;
        return ok({ done: true });
      },
    });
    // The guard's runs: its route.guard decisions.
    const call = async (identity: Identity) => {
      const stop = onDecision((request) => {
        if (request.action === "route.guard") runs.guard++;
      });
      try {
        return await executeRoute(
          match(r),
          req(method, "/api/t", method === "GET" ? undefined : {}),
          identity,
          deps,
          { resolveAgain: () => identity },
        );
      } finally {
        stop();
      }
    };
    return { runs, call };
  }

  const readTasks: ApiTokenLimits = { areas: { tasks: "read" } };

  it("refuses a write to a read-only area before the guard runs, naming the area and level", async () => {
    const { runs, call } = tasksRoute("POST", {
      area: "tasks",
      level: "write",
    });
    const res = await call(apiIdentity(readTasks));
    expect(res.status).toBe(403);
    const { error } = await res.json();
    expect(error).toMatchObject({
      code: "forbidden",
      area: "tasks",
      level: "write",
    });
    // No guard: a refused call learns nothing about the resource.
    expect(runs).toEqual({ guard: 0, handler: 0 });
  });

  it("lets the same token read the area, and a token without limits write it", async () => {
    const read = tasksRoute("GET", { area: "tasks", level: "read" });
    const readRes = await read.call(apiIdentity(readTasks));
    expect(readRes.status).toBe(200);
    expect(read.runs).toEqual({ guard: 1, handler: 1 });

    const write = tasksRoute("POST", { area: "tasks", level: "write" });
    const writeRes = await write.call(apiIdentity());
    expect(writeRes.status).toBe(200);
    expect(write.runs).toEqual({ guard: 1, handler: 1 });
  });

  it("refuses a limited token a route without an area, and lets a token without limits through", async () => {
    const limited = tasksRoute("GET", undefined);
    const refused = await limited.call(
      apiIdentity({ areas: { tasks: "write" } }),
    );
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe("forbidden");
    expect(limited.runs).toEqual({ guard: 0, handler: 0 });

    const full = tasksRoute("GET", undefined);
    expect((await full.call(apiIdentity())).status).toBe(200);
    expect(full.runs).toEqual({ guard: 1, handler: 1 });
  });

  it("lets a token with no areas call an always route", async () => {
    const always = tasksRoute("POST", "always");
    expect((await always.call(apiIdentity({ areas: {} }))).status).toBe(200);
    expect(always.runs).toEqual({ guard: 1, handler: 1 });
  });
});
