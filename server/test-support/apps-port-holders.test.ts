// The apps routes name the process that holds a failed app's port (task
// 542e81ed). After the 12-07 restore, apps showed failed while a process
// outside their unit served on their port; systemd's state alone said
// nothing about it. The properties, at the handler with injected deps:
// - only failed apps are asked about: a running or starting app's listener
//   can be its own process, and a stopped one has nothing to explain;
// - one question per request, with each failed app's own port;
// - the sentence rides in startError, next to an existing startError, and
//   the app keeps no startError when nobody holds the port;
// - every reply that carries an app's state carries it (list, get, register,
//   update, start, restart, archive);
// - a throw from the lookup never fails the request.
// describePortHolders itself is in app-port-owner.test.ts.
//
// Seam: appsHandlers with injected deps. Zero LLM, no server.

import { describe, expect, it, spyOn } from "bun:test";
import type { AppRuntime } from "../app-supervisor.ts";
import { createAppMessageLimiter } from "../app-message-limits.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import type { AppRecord } from "../../shared/types.ts";
import { appsHandlers, type AppsDeps } from "../routes/handlers/apps.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";

type Asked = { name: string; port: number }[];

function record(name: string, port: number): AppRecord {
  return {
    name,
    hostLabel: name,
    hostGen: 1,
    port,
    command: "bun run serve.ts",
    cwd: "/tmp",
    dataDir: `/tmp/data/${name}`,
    userId: "u-alice",
    username: "alice",
    createdBy: "Agent1",
    createdAt: 1,
  };
}

// Each name's sentence is unique, so a reply that shows another app's
// sentence, or one the lookup was never asked for, is told apart.
const held = (name: string) => `HOLDER-OF-${name}`;

function deps(
  records: AppRecord[],
  runtimes: Record<string, AppRuntime>,
  over: Partial<AppsDeps> = {},
): AppsDeps & { asked: Asked[] } {
  const asked: Asked[] = [];
  const byName = new Map(records.map((r) => [r.name, r]));
  const unexpected = (what: string) => () => {
    throw new Error(`unexpected ${what}`);
  };
  return {
    asked,
    appHostingUnsupportedReason: () => null,
    list: () => records,
    get: (name) => byName.get(name) ?? null,
    register: () => records[0]!,
    remove: unexpected("remove"),
    serverResources: () => ({ memoryMb: 16384, cpus: 8 }),
    update: (name, patch) => {
      const { description, ...rest } = patch;
      return {
        ...byName.get(name)!,
        ...rest,
        ...(typeof description === "string" ? { description } : {}),
      };
    },
    registrationGeneration: (app) => app.hostGen,
    thumbnails: {
      write: unexpected("write"),
      read: () => null,
      remove: () => {},
      removeRegistration: () => {},
    },
    resolveAgentPath: unexpected("resolveAgentPath"),
    readThumbnailFile: unexpected("readThumbnailFile"),
    now: () => 1000,
    resolveMessageTarget: () => "ok",
    resolveCreator: () => "unavailable",
    isPrivilegedAgent: () => false,
    guardDeps: () => ({}) as ReturnType<AppsDeps["guardDeps"]>,
    attributionFor: () => ({ createdBy: "Agent1", username: "alice" }),
    validateCwd: (cwd) => ({ ok: true, resolved: cwd }),
    projectForList: (_identity, _record, wire) => wire,
    publicUrl: () => null,
    shortUrl: () => null,
    canAccess: () => true,
    announce: () => {},
    announceRemoved: () => {},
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
    states: (names) =>
      new Map(
        names.flatMap((n) => (runtimes[n] ? [[n, runtimes[n]] as const] : [])),
      ),
    provablyNotRunning: () => true,
    logs: () => [],
    sendAsApp: () => ({ ok: true, messageId: "m-1" }),
    limiter: createAppMessageLimiter(),
    // Answers for every app it is asked about, except "free".
    portHolders: (apps) => {
      asked.push(apps.map(({ name, port }) => ({ name, port })));
      return new Map(
        apps
          .filter((a) => a.name !== "free")
          .map((a) => [a.name, held(a.name)]),
      );
    },
    ...over,
  };
}

const ctx = (name = "hello", body: unknown = undefined) =>
  ({
    identity: {
      scope: "agent",
      userId: "u-alice",
      role: "owner",
      agentId: "Agent1",
    },
    params: { name },
    body,
    rawBody: body === undefined ? "" : JSON.stringify(body),
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  }) as unknown as RouteHandlerContext;

const runtime = (
  state: AppRuntime["state"],
  startError?: string,
): AppRuntime => ({
  state,
  restartCount: 0,
  ...(startError ? { startError } : {}),
});

// The wire body of a handler result, sync or async.
async function body(result: unknown): Promise<AppWire> {
  const r = (await result) as { kind: string; body?: unknown };
  if (r.kind !== "json")
    throw new Error(`not a json reply: ${JSON.stringify(r)}`);
  return r.body as AppWire;
}

describe("apps routes: the process that holds a failed app's port", () => {
  // MUTANT: ask for every app, or skip the state filter (dies on `asked`
  // and on the running/starting/stopped startError). MUTANT: one call per
  // app (dies on `asked` length). MUTANT: drop the existing startError
  // (dies on "late").
  it("list asks once, for the failed apps only, and puts each sentence in that app's startError", async () => {
    const apps = [
      record("late", 4101),
      record("bare", 4102),
      record("up", 4103),
      record("booting", 4104),
      record("halted", 4105),
      record("free", 4106),
    ];
    const d = deps(apps, {
      late: runtime("failed", "the last start failed"),
      bare: runtime("failed"),
      up: runtime("running"),
      booting: runtime("starting"),
      halted: runtime("stopped"),
      free: runtime("failed"),
    });
    const list = (await body(
      appsHandlers(d)["apps.list"](ctx()),
    )) as unknown as AppWire[];
    const errorOf = Object.fromEntries(
      list.map((a) => [a.name, a.startError ?? null]),
    );
    expect(d.asked.length).toBe(1);
    expect(
      [...d.asked[0]!].sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual([
      { name: "bare", port: 4102 },
      { name: "free", port: 4106 },
      { name: "late", port: 4101 },
    ]);
    expect([
      errorOf.bare,
      errorOf.up,
      errorOf.booting,
      errorOf.halted,
      errorOf.free,
    ]).toEqual([held("bare"), null, null, null, null]);
    // Both facts survive: why the last start failed, and who holds the port.
    expect(errorOf.late).toContain("the last start failed");
    expect(errorOf.late).toContain(held("late"));
  });

  it("list does not ask when no app is failed", async () => {
    const d = deps([record("up", 4103)], { up: runtime("running") });
    await body(appsHandlers(d)["apps.list"](ctx()));
    expect(d.asked).toEqual([]);
  });

  // The read of one app, and every reply that answers a write with the
  // app's state: the start that fails on the taken port is where the caller
  // needs to read why. MUTANT: build any one of these wires from
  // deps.states without the helper (dies on that verb's row).
  const verbs: {
    verb: string;
    body?: unknown;
    archived?: boolean;
  }[] = [
    { verb: "apps.get" },
    {
      verb: "apps.register",
      body: {
        name: "hello",
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: "/tmp",
      },
    },
    { verb: "apps.update", body: { description: "a new blurb" } },
    { verb: "apps.start" },
    { verb: "apps.restart" },
    { verb: "apps.archive" },
    { verb: "apps.unarchive", archived: true },
  ];
  for (const { verb, body: input, archived } of verbs) {
    it(`${verb} on a failed app carries the holder, asked once with the app's port`, async () => {
      const app = {
        ...record("hello", 4200),
        ...(archived ? { archived: true } : {}),
      };
      const announced: (string | null)[] = [];
      const d = deps(
        [app],
        { hello: runtime("failed") },
        {
          announce: (wire) => announced.push(wire.startError ?? null),
        },
      );
      const wire = await body(appsHandlers(d)[verb]!(ctx("hello", input)));
      expect(d.asked).toEqual([[{ name: "hello", port: 4200 }]]);
      expect(wire.startError).toBe(held("hello"));
      // The office is told the same thing as the caller.
      for (const told of announced) expect(told).toBe(held("hello"));
    });
  }

  for (const state of ["running", "starting", "stopped"] as const) {
    it(`get on a ${state} app does not ask, and keeps its startError as it is`, async () => {
      const d = deps([record("hello", 4200)], {
        hello: runtime(state, "the last start failed"),
      });
      const wire = await body(appsHandlers(d)["apps.get"](ctx()));
      expect(d.asked).toEqual([]);
      expect(wire.startError).toBe("the last start failed");
    });
  }

  it("a failed app whose port nobody holds keeps its startError, or none", async () => {
    const d = deps(
      [record("free", 4106), record("late", 4101)],
      {
        free: runtime("failed"),
        late: runtime("failed", "the last start failed"),
      },
      {
        portHolders: (apps) => {
          d.asked.push([...apps]);
          return new Map();
        },
      },
    );
    const list = (await body(
      appsHandlers(d)["apps.list"](ctx()),
    )) as unknown as AppWire[];
    expect(d.asked.length).toBe(1);
    expect(list.map((a) => [a.name, a.startError ?? null])).toEqual([
      ["free", null],
      ["late", "the last start failed"],
    ]);
  });

  // MUTANT: no catch around portHolders (dies: the handler throws).
  it("a lookup that throws never fails the request: list and get answer, startError as it is", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const d = deps(
        [record("late", 4101), record("bare", 4102)],
        {
          late: runtime("failed", "the last start failed"),
          bare: runtime("failed"),
        },
        {
          portHolders: () => {
            throw new Error("netlink went away");
          },
        },
      );
      const handlers = appsHandlers(d);
      const list = (await body(
        handlers["apps.list"](ctx()),
      )) as unknown as AppWire[];
      const one = await body(handlers["apps.get"](ctx("late")));
      expect(list.map((a) => [a.name, a.startError ?? null])).toEqual([
        ["late", "the last start failed"],
        ["bare", null],
      ]);
      expect(one.startError).toBe("the last start failed");
    } finally {
      errors.mockRestore();
    }
  });
});
