// The app handlers over injected deps, for failures a real server does not
// give: a host that cannot run apps, a failed announcement, and an access
// change during a PATCH. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { type TestServer } from "./harness.ts";
import { createAppMessageLimiter } from "../app-message-limits.ts";
import { AppRegistryError } from "../app-registry.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import type { AppRecord } from "../../shared/types.ts";
import { appsHandlers, type AppsDeps } from "../routes/handlers/apps.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

// --- Announcing must never change what was announced (S3) -------------------
// Every announce call site sits after its commit point and inside the handler's
// outer try. If the injected wire seam throws, that catch would render an HTTP
// failure for a mutation that REALLY HAPPENED - and the caller's natural
// response to a 500 is a retry that can only ever be told the name is taken, or
// already gone. Driven through appsHandlers directly, because the point is a
// dependency the real server does not let you break.

function throwingDeps(over: Partial<AppsDeps> = {}): AppsDeps {
  const record: AppRecord = {
    name: "hello",
    hostLabel: "hello",
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/tmp",
    dataDir: "/tmp/data/hello",
    userId: "u-alice",
    username: "alice",
    createdBy: "Agent1",
    createdAt: 1,
  };
  const boom = () => {
    throw new Error("the wire is on fire");
  };
  return {
    appHostingUnsupportedReason: () => null,
    list: () => [record],
    get: () => record,
    register: () => record,
    remove: () => record,
    serverResources: () => ({ memoryMb: 16384, cpus: 8 }),
    update: () => record,
    resolveMessageTarget: () => "ok",
    resolveCreator: () => "unavailable",
    isPrivilegedAgent: () => false,
    // No fit lookup: a slider owner's chosen target never fits here.
    guardDeps: () => ({}) as ReturnType<AppsDeps["guardDeps"]>,
    attributionFor: () => ({ createdBy: "Agent1", username: "alice" }),
    validateCwd: (cwd) => ({ ok: true, resolved: cwd }),
    projectForList: (_identity, _record, wire) => wire,
    publicUrl: () => null,
    shortUrl: () => null,
    canAccess: () => true,
    registrationGeneration: (app) => app.hostGen,
    thumbnails: {
      write: () => {},
      read: () => null,
      remove: () => {},
      removeRegistration: () => {},
    },
    resolveAgentPath: () => null,
    readThumbnailFile: async () => ({ ok: false }),
    now: () => 1,
    announce: boom,
    announceRemoved: boom,
    provisionToken: () => true,
    revokeToken: () => {},
    retireRegistration: () => {},
    invalidateRegistration: () => {},
    install: () => {},
    reinstall: () => {},
    teardown: () => {},
    start: () => {},
    stop: () => {},
    keepOff: () => {},
    restart: () => {},
    states: () => new Map(),
    provablyNotRunning: () => {
      throw new Error("not implemented");
    },
    logs: () => [],
    sendAsApp: () => ({ ok: true, messageId: "m-1" }),
    limiter: createAppMessageLimiter(),
    ...over,
  };
}

const unitCtx = (
  body: unknown = {},
  params: Record<string, string> = { name: "hello" },
): RouteHandlerContext => ({
  identity: {
    scope: "user",
    userId: "u-alice",
    role: "owner",
  } as unknown as RouteHandlerContext["identity"],
  params,
  body,
  rawBody: JSON.stringify(body ?? {}),
  query: new URLSearchParams(),
  req: new Request("http://localhost/"),
});

describe("routes/apps: a host that cannot run apps", () => {
  const reason = "App hosting is off on this host.";
  // Every dependency except the host check records its call, so a refusal
  // that reached the registry or the supervisor shows up in `touched`.
  function unsupportedDeps() {
    const touched: string[] = [];
    const base = throwingDeps();
    const recorded = Object.fromEntries(
      Object.entries(base).map(([key, value]) => [
        key,
        typeof value === "function"
          ? (...args: unknown[]) => {
              touched.push(key);
              return (value as (...a: unknown[]) => unknown)(...args);
            }
          : value,
      ]),
    ) as unknown as AppsDeps;
    return {
      touched,
      deps: { ...recorded, appHostingUnsupportedReason: () => reason },
    };
  }

  it("refuses every route that would change or run an app with 501 before any side effect", async () => {
    for (const [opId, body] of [
      [
        "apps.register",
        { name: "hello", command: "bun run serve.ts", cwd: "/tmp" },
      ],
      ["apps.update", { command: "bun run other.ts" }],
      ["apps.start", {}],
      ["apps.stop", {}],
      ["apps.restart", {}],
      ["apps.reload", {}],
      ["apps.logs", {}],
      ["apps.archive", {}],
      ["apps.unarchive", {}],
      ["apps.setThumbnail", {}],
    ] as const) {
      const { touched, deps } = unsupportedDeps();
      const result = await appsHandlers(deps)[opId](unitCtx(body));
      expect(result).toMatchObject({
        kind: "error",
        status: 501,
        code: "apps_not_supported",
        message: reason,
      });
      expect(touched).toEqual([]);
    }
  });

  it("still lists apps and deletes one registered before", async () => {
    const { deps } = unsupportedDeps();
    const handlers = appsHandlers({
      ...deps,
      announceRemoved: () => {},
    });
    const listed = await handlers["apps.list"](unitCtx());
    expect(listed).toMatchObject({ kind: "json" });
    const removed = await handlers["apps.delete"](unitCtx());
    expect(removed.kind).not.toBe("error");
  });
});

describe("routes/apps: a failed announcement never rewrites a committed answer", () => {
  it("keeps teardown, retirement, auth purge, token revoke and removal synchronous and ordered", () => {
    const calls: string[] = [];
    const handlers = appsHandlers(
      throwingDeps({
        teardown: () => calls.push("teardown"),
        retireRegistration: () => calls.push("retire"),
        invalidateRegistration: () => calls.push("invalidate"),
        revokeToken: () => calls.push("revoke-token"),
        remove: () => {
          calls.push("remove");
          return throwingDeps().get("hello");
        },
        announceRemoved: () => calls.push("announce"),
      }),
    );
    const result = handlers["apps.delete"](unitCtx());
    expect(result).not.toBeInstanceOf(Promise);
    expect(calls).toEqual([
      "teardown",
      "retire",
      "invalidate",
      "revoke-token",
      "remove",
      "announce",
    ]);
  });

  it("a partial delete keeps the reservation and converges on retry", async () => {
    const calls: string[] = [];
    const record = throwingDeps().get("hello")!;
    let live: AppRecord | null = record;
    let revokeAttempts = 0;
    const handlers = appsHandlers(
      throwingDeps({
        get: () => live,
        teardown: () => {
          calls.push("teardown");
        },
        retireRegistration: () => {
          calls.push("retire");
        },
        invalidateRegistration: () => {
          calls.push("invalidate");
        },
        revokeToken: () => {
          calls.push("revoke-token");
          if (revokeAttempts++ === 0) {
            throw new AppRegistryError(
              "persist_failed",
              "token store unavailable",
            );
          }
        },
        remove: () => {
          calls.push("remove");
          const removed = live;
          live = null;
          return removed;
        },
        announceRemoved: () => {
          calls.push("announce");
        },
      }),
    );

    const first = await handlers["apps.delete"](unitCtx());
    expect(first.kind).toBe("error");
    if (first.kind !== "error") throw new Error("expected handler error");
    expect(first.status).toBe(500);
    expect(live).toBe(record);
    expect(calls).toEqual(["teardown", "retire", "invalidate", "revoke-token"]);

    const second = await handlers["apps.delete"](unitCtx());
    expect(second.kind).toBe("noContent");
    expect(live).toBeNull();
    expect(calls.slice(4)).toEqual([
      "teardown",
      "retire",
      "invalidate",
      "revoke-token",
      "remove",
      "announce",
    ]);
  });

  it("register still answers 201 with the app when announcing throws", async () => {
    const handlers = appsHandlers(throwingDeps());
    const res = await handlers["apps.register"](
      unitCtx(
        {
          name: "hello",
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd: "/tmp",
        },
        {},
      ),
    );
    expect(res.kind).toBe("json");
    if (res.kind !== "json") throw new Error("expected json");
    expect(res.status).toBe(201);
    expect((res.body as AppWire).name).toBe("hello");
  });

  it("update still answers 200 with the app when announcing throws", async () => {
    const handlers = appsHandlers(throwingDeps());
    const res = await handlers["apps.update"](unitCtx({ description: "x" }));
    expect(res.kind).toBe("json");
    if (res.kind !== "json") throw new Error("expected json");
    expect(res.status ?? 200).toBe(200);
    expect((res.body as AppWire).name).toBe("hello");
  });

  it("delete still answers 204 when announcing throws - the app IS gone", async () => {
    // The worst of the four: a 500 here would invite a retry against a record
    // the registry has already removed.
    const handlers = appsHandlers(throwingDeps());
    const res = await handlers["apps.delete"](unitCtx());
    expect(res.kind).toBe("noContent");
  });

  it("start still answers 200 with the app's state when announcing throws", async () => {
    let started = 0;
    const handlers = appsHandlers(
      throwingDeps({
        start: () => {
          started++;
        },
      }),
    );
    const res = await handlers["apps.start"](unitCtx());
    expect(res.kind).toBe("json");
    if (res.kind !== "json") throw new Error("expected json");
    expect(started).toBe(1);
    expect((res.body as AppWire).name).toBe("hello");
  });
});

// --- PATCH cwd: the privileged guard holds across the folder checks --------
// A PATCH with a cwd awaits validateCwd (and folderRefusal) after the
// privileged guard. A human can promote an agent, or point the app at a
// privileged agent, inside that await; the write must answer to what is
// true at the write (task 72a1524f; formal/apps mutant noCwdRecheck). Driven
// through appsHandlers because only an injected validateCwd can hold the
// await open while the test acts.
describe("routes/apps: PATCH cwd checks privilege again after its await", () => {
  const ownerAgent = "agent-owner";
  const privAgent = "agent-priv";
  const agentCtx = (agentId: string, body: unknown) => ({
    ...unitCtx(body),
    identity: {
      scope: "agent",
      agentId,
      userId: "u-alice",
    } as unknown as RouteHandlerContext["identity"],
  });

  type Flip = (s: {
    privileged: Set<string>;
    setReread: (r: AppRecord) => void;
  }) => void;

  // One PATCH {cwd}. `flip` runs while validateCwd is pending.
  async function patchCwdWith(opts: {
    ctx: RouteHandlerContext;
    privileged: string[];
    flip: Flip;
  }) {
    const base = throwingDeps().get("hello")!;
    const record: AppRecord = { ...base, createdByAgentId: ownerAgent };
    let reread: AppRecord = record;
    let getCalls = 0;
    const privileged = new Set(opts.privileged);
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const handlers = appsHandlers(
      throwingDeps({
        get: () => (getCalls++ === 0 ? record : reread),
        isPrivilegedAgent: (id) => privileged.has(id),
        validateCwd: async (cwd) => {
          calls.push("validateCwd");
          await gate;
          return { ok: true, resolved: cwd };
        },
        update: (_name, patch) => {
          calls.push("update");
          return { ...reread, ...patch } as AppRecord;
        },
        reinstall: () => calls.push("reinstall"),
        announce: () => calls.push("announce"),
      }),
    );
    const pending = handlers["apps.update"]({
      ...opts.ctx,
      body: { cwd: "/srv/chosen" },
      rawBody: JSON.stringify({ cwd: "/srv/chosen" }),
    });
    // Let the handler reach the await, then change the world inside it.
    for (let i = 0; i < 5 && !calls.includes("validateCwd"); i++) {
      await Promise.resolve();
    }
    // The enabling condition: the first guard passed and the await is open.
    expect(calls).toEqual(["validateCwd"]);
    opts.flip({ privileged, setReread: (r) => (reread = r) });
    release();
    const result = await pending;
    return { result, calls };
  }

  const refused = (result: unknown) => {
    const r = result as { kind: string; status?: number; code?: string };
    return { kind: r.kind, status: r.status, code: r.code };
  };
  const FORBIDDEN = { kind: "error", status: 403, code: "forbidden" };

  it("refuses a Standard agent when the owner agent is made Privileged in the await", async () => {
    const { result, calls } = await patchCwdWith({
      ctx: agentCtx("agent-std", {}),
      privileged: [],
      flip: ({ privileged }) => privileged.add(ownerAgent),
    });
    expect(refused(result)).toEqual(FORBIDDEN);
    expect(calls).toEqual(["validateCwd"]);
  });

  it("refuses a Standard agent when the app is pointed at a Privileged agent in the await", async () => {
    const { result, calls } = await patchCwdWith({
      ctx: agentCtx("agent-std", {}),
      privileged: [privAgent],
      flip: ({ setReread }) =>
        setReread({
          ...throwingDeps().get("hello")!,
          createdByAgentId: privAgent,
        }),
    });
    expect(refused(result)).toEqual(FORBIDDEN);
    expect(calls).toEqual(["validateCwd"]);
  });

  it("refuses a Privileged agent that is made Standard in the await", async () => {
    const { result, calls } = await patchCwdWith({
      ctx: agentCtx(privAgent, {}),
      privileged: [privAgent, ownerAgent],
      flip: ({ privileged }) => privileged.delete(privAgent),
    });
    expect(refused(result)).toEqual(FORBIDDEN);
    expect(calls).toEqual(["validateCwd"]);
  });

  // Controls: the same window writes when nothing makes the caller unfit.
  it("writes for a human caller and for a Standard agent when nothing changes", async () => {
    const human = await patchCwdWith({
      ctx: unitCtx({}),
      privileged: [],
      flip: ({ privileged }) => privileged.add(ownerAgent),
    });
    expect(human.result.kind).toBe("json");
    expect(human.calls).toEqual([
      "validateCwd",
      "update",
      "reinstall",
      "announce",
    ]);

    const quiet = await patchCwdWith({
      ctx: agentCtx("agent-std", {}),
      privileged: [],
      flip: () => {},
    });
    expect(quiet.result.kind).toBe("json");
    expect(quiet.calls).toEqual([
      "validateCwd",
      "update",
      "reinstall",
      "announce",
    ]);
  });
});
