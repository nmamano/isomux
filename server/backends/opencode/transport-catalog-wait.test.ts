// An OpenCode turn that waits for the model catalog.
import { effortUnavailableNotice } from "../effort-notice.ts";
import { afterEach, expect, it } from "bun:test";
import {
  discoverOpenCodeModels,
  OPENCODE_CATALOG_LOAD_LIMIT_MS,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
} from "./catalog.ts";
import { OPENCODE_EFFORT_CATALOG_UNAVAILABLE } from "./transport-failures.ts";
import {
  FAKE_CWD,
  FAKE_SESSION,
  framesOf,
  modelRow,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import {
  DEADLINE_MS,
  drivenTurn,
  missPreStreamDeadline,
  type Driven,
  type DrivenOptions,
} from "./driven-turn.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// ---------------------------------------------------------------------------
// Turns on a driven clock: the stream deadline, recovery and the progress
// check.

const f = framesOf(FAKE_SESSION);

const driven = (options?: DrivenOptions) => drivenTurn(cleanups, options);

// ---------------------------------------------------------------------------
// The catalog wait.

// The catalog wait starts once the stream is open; a heartbeat keeps the
// stream deadline away while the clock passes the wait's bound.
async function passCatalogWait(turn: Driven): Promise<void> {
  await settleUntil(() => false);
  await turn.beat(DEADLINE_MS);
}

it("runs a turn at default effort with a notice when the catalog is slow, and keeps the late catalog", async () => {
  const turn = driven({ fake: { hold: { catalog: "first" } } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  expect(turn.fake.heldCount("catalog"), "the catalog is pending").toBe(1);
  await passCatalogWait(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.fake.calls("POST", /\/model$/)[0].body, "no variant").toEqual({
    model: { providerID: "provider", id: "model" },
  });
  expect(turn.notices).toEqual([OPENCODE_EFFORT_CATALOG_UNAVAILABLE]);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
  expect(turn.lease.marked, "a slow catalog does not mark the server").toEqual(
    [],
  );

  turn.fake.release("catalog");
  await turn.send();
  expect(
    turn.fake.calls("POST", /\/model$/)[1].body,
    "the late catalog was kept",
  ).toEqual({
    model: { providerID: "provider", id: "model", variant: "high" },
  });
  expect(turn.fake.count("catalog"), "no second catalog request").toBe(1);
  expect(turn.notices, "no notice once the catalog loads").toHaveLength(1);
});

it("aborts a catalog load that never answers at its bound, and the next turn loads again", async () => {
  const turn = driven({ fake: { hold: { catalog: "first" } } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  await passCatalogWait(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.notices).toEqual([OPENCODE_EFFORT_CATALOG_UNAVAILABLE]);
  // The load timer was armed when the transport acquired its lease, at 0.
  turn.clock.advance(OPENCODE_CATALOG_LOAD_LIMIT_MS - DEADLINE_MS - 1);
  await settleUntil(() => false);
  expect(turn.fake.heldCount("catalog"), "still loading before the bound").toBe(
    1,
  );
  turn.clock.advance(1);
  await settleUntil(() => false);
  await turn.send();
  expect(turn.fake.count("catalog"), "the next turn loads again").toBe(2);
  expect(turn.fake.calls("POST", /\/model$/)[1].body).toEqual({
    model: { providerID: "provider", id: "model", variant: "high" },
  });
});

it("does not cancel another waiter when a turn stops waiting for the catalog", async () => {
  const turn = driven({ fake: { hold: { catalog: "first" } } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  let listed: string[] | undefined;
  let listFailed = false;
  void discoverOpenCodeModels(turn.lease.supervisor, FAKE_CWD).then(
    (models) => {
      listed = models.flatMap((model) =>
        model.supportedEfforts.map(({ level }) => `${model.id}:${level}`),
      );
    },
    () => {
      listFailed = true;
    },
  );
  await passCatalogWait(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.notices).toEqual([OPENCODE_EFFORT_CATALOG_UNAVAILABLE]);
  expect(listed, "the other waiter still waits").toBeUndefined();
  expect(listFailed, "the other waiter was not cancelled").toBe(false);
  turn.fake.release("catalog");
  await settleUntil(() => listed !== undefined);
  expect(listed).toEqual(["provider/model:high"]);
  expect(turn.fake.count("catalog"), "one shared load").toBe(1);
});

// 2.2.5 answers /api/model with 503 while the server starts (at once) and
// while the folder's plugins finish setup (after a wait of up to 5 s). Both
// mean "not ready yet" (task 2f759503).
const NOT_READY = [
  () =>
    Response.json(
      { code: "service_starting" },
      { status: 503, headers: { "retry-after": "1" } },
    ),
  () =>
    Response.json(
      {
        _tag: "ServiceUnavailableError",
        message: "Location plugins did not finish activating",
        service: "plugin",
      },
      { status: 503 },
    ),
];

// Each answer waits one macrotask, as a real socket read does: a loop that
// asks again with no pause still lets the test count its requests. As fetch
// does, a request on an aborted signal fails.
function notReadyCatalog(times: number): FakeOptions["override"] {
  let answered = 0;
  return (route, { init }) => {
    if (route !== "catalog" || answered >= times) return undefined;
    if (init?.signal?.aborted)
      return Promise.reject(new DOMException("aborted", "AbortError"));
    const answer = NOT_READY[answered++ % NOT_READY.length];
    return new Promise<Response>((resolve) =>
      setImmediate(() => resolve(answer())),
    );
  };
}

// Small clock steps, so the turn's own deadlines stay far away.
async function untilCatalogRequests(turn: Driven, count: number) {
  for (let step = 0; step < 40 && turn.fake.count("catalog") < count; step++) {
    turn.clock.advance(25);
    await settleUntil(() => turn.fake.count("catalog") >= count, 20);
  }
}

it("asks again while OpenCode answers 503 for the catalog, and the turn gets the catalog", async () => {
  const turn = driven({ fake: { override: notReadyCatalog(2) } });
  void turn.send();
  await settleUntil(() => turn.fake.count("catalog") > 0);
  await untilCatalogRequests(turn, 3);
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.fake.calls("POST", /\/model$/)[0].body, "the variant").toEqual({
    model: { providerID: "provider", id: "model", variant: "high" },
  });
  expect(turn.notices).toEqual([]);
  expect(turn.fake.count("catalog"), "two 503s and one success").toBe(3);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toMatchObject([{ status: "completed" }]);
});

it("does not ask again for a catalog that fails with another status", async () => {
  const turn = driven({ fake: { status: { catalog: 500 } } });
  void turn.send();
  // The clock does not move: only a load that fails at once lets the turn
  // reach its prompt.
  await settleUntil(() => turn.fake.prompts() > 0);
  expect(turn.notices).toEqual([OPENCODE_EFFORT_CATALOG_UNAVAILABLE]);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  turn.clock.advance(10_000);
  await settleUntil(() => false);
  expect(turn.fake.count("catalog")).toBe(1);
});

it("stops asking for a catalog that answers 503 at the cap, and names the 503", async () => {
  const cap = OPENCODE_EVENT_STREAM_DEADLINE_MS;
  const turn = driven({ fake: { override: notReadyCatalog(Infinity) } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  let failure: unknown;
  let listed = false;
  void discoverOpenCodeModels(turn.lease.supervisor, FAKE_CWD).then(
    () => {
      listed = true;
    },
    (error) => {
      failure = error;
    },
  );
  await passCatalogWait(turn);
  await settleUntil(() => turn.fake.prompts() > 0);
  turn.fake.emit(f.delivered(turn.fake.input(1)));
  turn.complete();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.notices).toEqual([OPENCODE_EFFORT_CATALOG_UNAVAILABLE]);
  // The load started when the transport acquired its lease, at 0.
  for (let passed = DEADLINE_MS; passed < cap - 1;) {
    const step = Math.min(100, cap - 1 - passed);
    turn.clock.advance(step);
    passed += step;
    await settleUntil(() => false, 5);
  }
  expect(failure, "still asking before the cap").toBeUndefined();
  expect(listed).toBe(false);
  const asked = turn.fake.count("catalog");
  expect(asked, "it kept asking").toBeGreaterThan(cap / 1_000);
  expect(asked, "with a pause between requests").toBeLessThan(cap / 100);
  for (let step = 0; step < 20 && failure === undefined; step++) {
    turn.clock.advance(100);
    await settleUntil(() => failure !== undefined, 5);
  }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).name, "not a bare abort").not.toBe("AbortError");
  expect((failure as Error).message, "the last answer").toContain("503");
  const atFailure = turn.fake.count("catalog");
  turn.clock.advance(10_000);
  await settleUntil(() => false);
  expect(turn.fake.count("catalog"), "no request after the failure").toBe(
    atFailure,
  );
});

for (const [when, leaseOptions] of [
  ["a turn entry", (replace: () => void) => ({ onBeginTurn: replace })],
  ["pre-prompt recovery", (replace: () => void) => ({ onRecover: replace })],
] as const)
  it(`resolves the effort on the server that ${when} replaced`, async () => {
    let serverKey = "old";
    const catalogReads: string[] = [];
    const turn = driven({
      fake: {
        ...(when === "pre-prompt recovery"
          ? { hold: { event: "first" }, health: "silent" as const }
          : {}),
        models: () => {
          catalogReads.push(serverKey);
          return [
            modelRow("provider", "model", {
              variants: [
                { id: serverKey === "old" ? "high" : "low", settings: {} },
              ],
            }),
          ];
        },
      },
      lease: {
        serverKey: () => serverKey,
        ...leaseOptions(() => {
          serverKey = "new";
        }),
      },
    });
    const sending = turn.send();
    if (when === "pre-prompt recovery") {
      await settleUntil(() => turn.fake.count("event") > 0);
      await missPreStreamDeadline(turn);
    }
    await settleUntil(() => turn.fake.prompts() > 0);
    await sending;
    expect(catalogReads.at(-1), "the prompt's server was read").toBe("new");
    expect(turn.fake.calls("POST", /\/model$/)[0].body).toEqual({
      model: { providerID: "provider", id: "model" },
    });
    expect(turn.notices).toEqual([
      effortUnavailableNotice("provider/model", "high"),
    ]);
  });

it("sends no prompt when the member stops the turn during the catalog wait", async () => {
  const turn = driven({ fake: { hold: { catalog: "first" } } });
  void turn.send();
  await settleUntil(() => turn.fake.count("event") > 0);
  await settleUntil(() => false);
  await turn.transport.abort();
  await passCatalogWait(turn);
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.fake.prompts(), "no prompt").toBe(0);
});
