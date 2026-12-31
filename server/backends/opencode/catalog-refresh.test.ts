// The model list of a server that changes it while it runs (task 5b1032b7):
// who reads the list of now, who the kept one, and when a new list replaces
// the kept one. The first load of a list is in catalog.test.ts.
//
// Seam: the catalog's functions over the fake OpenCode 2 server, on a driven
// clock.

import { afterEach, describe, expect, it } from "bun:test";
import { createOpenCodeBackend } from "./adapter.ts";
import {
  currentCatalog,
  discoverOpenCodeModels,
  keptCatalog,
  listedCatalog,
  OPENCODE_CATALOG_LOAD_LIMIT_MS,
  OPENCODE_CATALOG_LOSS_CONFIRM_MS,
  OPENCODE_CATALOG_LOSS_POLL_MS,
  OPENCODE_CATALOG_PATIENCE_MS,
  refreshCatalog,
  type DiscoveredOpenCodeModel,
} from "./catalog.ts";
import {
  drivenClock,
  FAKE_CWD,
  fakeOpenCode,
  fakeSupervisor,
  modelRow,
  settleUntil,
} from "./fake-opencode-v2.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CONFIRM = OPENCODE_CATALOG_LOSS_CONFIRM_MS;
const POLL = OPENCODE_CATALOG_LOSS_POLL_MS;
const PATIENCE = OPENCODE_CATALOG_PATIENCE_MS;

const free = (provider: string, id: string) =>
  modelRow(provider, id, {
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  });
const FREE = free("opencode", "free");
const FREE_TWO = free("opencode", "free-two");
const PAID = modelRow("opencode", "paid");
const PAID_TWO = modelRow("opencode", "paid-two");
const GO = modelRow("opencode-go", "paid");
const OWN = modelRow("own", "llama");
const OWN_TWO = modelRow("own", "llama-two");
const KEY = ["OPENCODE_API_KEY"];

type Row = Record<string, unknown>;
const idsOf = (rows: Row[]) =>
  rows.map((row) => `${String(row.providerID)}/${String(row.modelID)}`).sort();
const ids = (models: DiscoveredOpenCodeModel[]) =>
  models.map((model) => model.id).sort();

// A list's state: its model ids once it is there.
type State = { value: string[] | "pending" | Error };
function watch(load: Promise<DiscoveredOpenCodeModel[]>): State {
  const state: State = { value: "pending" };
  load.then(
    (models) => (state.value = ids(models)),
    (error: unknown) =>
      (state.value = error instanceof Error ? error : new Error(String(error))),
  );
  return state;
}

// A server that lists `rows`, with the first list kept.
async function office(rows: Row[], launchVariables: string[] = []) {
  const s = {
    rows,
    // An HTTP error for the list.
    status: null as number | null,
    // The list's answers wait for answer(), each with the rows of its request.
    hold: false,
    serverKey: "server-1",
  };
  const held: (() => void)[] = [];
  const fake = fakeOpenCode({
    override: (route) => {
      if (route !== "catalog") return undefined;
      const answer =
        s.status === null
          ? Response.json({ data: s.rows })
          : new Response("", { status: s.status });
      return s.hold
        ? new Promise((resolve) => held.push(() => resolve(answer)))
        : answer;
    },
  });
  cleanups.push(fake.restore);
  const { supervisor } = fakeSupervisor({
    launchVariables,
    serverKey: () => s.serverKey,
  });
  const lease = await supervisor.acquire();
  const { scheduler, advance } = drivenClock();
  const kept = () => keptCatalog(supervisor, lease, FAKE_CWD, scheduler);
  if (rows.length > 0) await kept();
  const reads = () => fake.calls("GET", /^\/api\/model$/).length;
  const quiet = () => settleUntil(() => false, 20);
  return {
    s,
    supervisor,
    lease,
    kept: async () => ids(await kept()),
    keep: () => watch(kept()),
    listed: () => listedCatalog(supervisor, lease, FAKE_CWD),
    refresh: () =>
      watch(refreshCatalog(supervisor, lease, FAKE_CWD, scheduler)),
    current: () =>
      watch(currentCatalog(supervisor, lease, FAKE_CWD, scheduler)),
    // The picker, and with currentOnly the daily check.
    list: (currentOnly = false) =>
      watch(
        discoverOpenCodeModels(supervisor, FAKE_CWD, {
          currentOnly,
          scheduler,
        }),
      ),
    reads,
    quiet,
    heldReads: () => held.length,
    async answer() {
      for (const release of held.splice(0)) release();
      await quiet();
    },
    // Lets the clock pass in small steps, with each step's requests.
    async pass(ms: number) {
      await quiet();
      for (let passed = 0; passed < ms; passed += 250) {
        advance(250);
        await settleUntil(() => false, 8);
      }
      await quiet();
    },
  };
}

describe("the list of now replaces the kept one", () => {
  it("shows the picker a model that came since, and gives it to the turns after with no read of their own", async () => {
    const o = await office([FREE]);
    o.s.rows = [FREE, PAID];
    const picker = o.list();
    await o.quiet();
    expect(picker.value).toEqual(idsOf([FREE, PAID]));
    const reads = o.reads();
    expect(await o.kept()).toEqual(idsOf([FREE, PAID]));
    expect(o.reads()).toBe(reads);
  });

  it("drops a model only after it is missing for the whole confirm time", async () => {
    const o = await office([OWN, OWN_TWO]);
    o.s.rows = [OWN];
    const check = o.list(true);
    await o.pass(CONFIRM - POLL);
    expect(check.value).toBe("pending");
    expect(await o.kept()).toEqual(idsOf([OWN, OWN_TWO]));
    await o.pass(2 * POLL);
    expect(check.value).toEqual(idsOf([OWN]));
    expect(await o.kept()).toEqual(idsOf([OWN]));
    // The next listing compares with the new list, so it waits for nothing.
    const next = o.list(true);
    await o.quiet();
    expect(next.value).toEqual(idsOf([OWN]));
  });

  // OpenCode 2.6.6 hides the models of the config while it reloads a changed
  // plugin (measured: 0.3 s, plus the plugin's setup).
  it("never takes a part that OpenCode lists while it loads its plugins again", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const check = o.list(true);
    await o.pass(CONFIRM / 2);
    expect(check.value).toBe("pending");
    // The condition: the part was read, more than once.
    expect(o.reads()).toBeGreaterThan(2);
    o.s.rows = [FREE, OWN];
    await o.pass(2 * POLL);
    expect(check.value).toEqual(idsOf([FREE, OWN]));
    expect(await o.kept()).toEqual(idsOf([FREE, OWN]));
  });

  it("gives a model that goes missing later its own confirm time", async () => {
    const o = await office([FREE, OWN, OWN_TWO]);
    o.s.rows = [FREE, OWN];
    const check = o.list(true);
    await o.pass(CONFIRM - 2 * POLL);
    // The second model goes for a moment, over the end of the first's time.
    o.s.rows = [FREE];
    await o.pass(4 * POLL);
    expect(check.value).toBe("pending");
    o.s.rows = [FREE, OWN];
    await o.pass(CONFIRM);
    expect(check.value).toEqual(idsOf([FREE, OWN]));
  });

  it("starts the confirm time again when another model goes just as it ends", async () => {
    const o = await office([FREE, OWN, OWN_TWO]);
    o.s.rows = [FREE, OWN];
    const check = o.list(true);
    // The read at the end of the time is the first that lacks both.
    await o.pass(CONFIRM - 250);
    o.s.rows = [FREE];
    await o.pass(3 * POLL);
    expect(check.value).toBe("pending");
    await o.pass(CONFIRM);
    expect(check.value).toEqual(idsOf([FREE]));
  });

  it("gives up at the load limit on a list that never stays the same, and keeps the last one", async () => {
    const o = await office([FREE, OWN, OWN_TWO]);
    const parts = [
      [FREE, OWN],
      [FREE, OWN_TWO],
    ];
    const turn = CONFIRM / 2;
    o.s.rows = parts[0];
    const check = o.list(true);
    for (let at = 0; at < OPENCODE_CATALOG_LOAD_LIMIT_MS - turn; at += turn) {
      await o.pass(turn);
      o.s.rows = parts[(at / turn + 1) % 2];
    }
    expect(check.value).toBe("pending");
    await o.pass(2 * turn);
    expect(check.value).toBeInstanceOf(Error);
    expect(await o.kept()).toEqual(idsOf([FREE, OWN, OWN_TWO]));
  });

  // With OPENCODE_API_KEY in the server's env, only OpenCode's Console hides
  // the paid models: no plugin reload does (measured on 2.6.6).
  it("drops the paid models of OpenCode's own provider at once when the server's key cannot pay", async () => {
    const o = await office([FREE, PAID, PAID_TWO, OWN], KEY);
    o.s.rows = [FREE, OWN];
    const picker = o.list();
    await o.quiet();
    expect(picker.value).toEqual(idsOf([FREE, OWN]));
    expect(await o.kept()).toEqual(idsOf([FREE, OWN]));
  });

  const PARTS: { name: string; start: Row[]; now: Row[]; env?: string[] }[] = [
    {
      // A key in opencode.json leaves with the config during a plugin reload,
      // and the paid models with it (measured on 2.6.6: 90 models, then 10).
      name: "the server has no key in its env",
      start: [FREE, PAID],
      now: [FREE],
      env: [],
    },
    {
      name: "another provider's model is missing too",
      start: [FREE, PAID, OWN],
      now: [FREE],
    },
    {
      name: "the provider still lists a paid model",
      start: [FREE, PAID, PAID_TWO],
      now: [FREE, PAID],
    },
    {
      name: "only the other provider of the key lists no paid model",
      start: [PAID, PAID_TWO, GO],
      now: [PAID],
    },
  ];
  for (const { name, start, now, env = KEY } of PARTS)
    it(`waits the confirm time for missing paid models when ${name}`, async () => {
      const o = await office(start, env);
      o.s.rows = now;
      const check = o.list(true);
      await o.pass(CONFIRM - POLL);
      expect(check.value).toBe("pending");
      expect(await o.kept()).toEqual(idsOf(start));
      await o.pass(2 * POLL);
      expect(check.value).toEqual(idsOf(now));
    });
});

describe("a list of now that fails or is slow", () => {
  for (const [name, break_] of [
    ["fails", (s: { status: number | null }) => (s.status = 500)],
    ["is empty", (s: { rows: Row[] }) => (s.rows = [])],
  ] as const)
    it(`gives the picker the kept list and the check an error when it ${name}`, async () => {
      const o = await office([FREE, PAID]);
      break_(o.s);
      const [picker, check] = [o.list(), o.list(true)];
      await o.quiet();
      expect(picker.value).toEqual(idsOf([FREE, PAID]));
      expect(check.value).toBeInstanceOf(Error);
      expect(await o.kept()).toEqual(idsOf([FREE, PAID]));
    });

  it("gives the picker the kept list after its patience, holds no turn, and still takes the late list", async () => {
    const o = await office([FREE]);
    o.s.rows = [FREE, PAID];
    o.s.hold = true;
    const [picker, check] = [o.list(), o.list(true)];
    await o.pass(PATIENCE - 250);
    expect(picker.value).toBe("pending");
    // A turn's read: no wait, and no request.
    const reads = o.reads();
    expect(await o.kept()).toEqual(idsOf([FREE]));
    expect(o.reads()).toBe(reads);
    await o.pass(500);
    expect(picker.value).toEqual(idsOf([FREE]));
    expect(check.value).toBe("pending");
    await o.answer();
    expect(check.value).toEqual(idsOf([FREE, PAID]));
    expect(await o.kept()).toEqual(idsOf([FREE, PAID]));
  });

  it("gives the picker the kept list while a loss waits for its confirm time", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const picker = o.list();
    await o.pass(PATIENCE + 250);
    expect(picker.value).toEqual(idsOf([FREE, OWN]));
    // The load goes on without the picker.
    await o.pass(CONFIRM);
    expect(await o.kept()).toEqual(idsOf([FREE]));
  });

  // Nobody waits for the load any more: a rejection that nothing catches ends
  // the office process, and fails this test.
  it("catches a load that fails after the picker left it", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const picker = o.list();
    await o.pass(PATIENCE + 250);
    expect(picker.value).toEqual(idsOf([FREE, OWN]));
    o.s.status = 500;
    const reads = o.reads();
    await o.pass(2 * POLL);
    expect(o.reads()).toBeGreaterThan(reads);
    expect(await o.kept()).toEqual(idsOf([FREE, OWN]));
  });

  it("waits longer than its patience for the first list of a server", async () => {
    const o = await office([]);
    o.s.rows = [FREE];
    o.s.hold = true;
    const picker = o.list();
    await o.pass(2 * PATIENCE);
    expect(picker.value).toBe("pending");
    await o.answer();
    expect(picker.value).toEqual(idsOf([FREE]));
  });

  it("passes the check's choice through the backend", async () => {
    const o = await office([FREE]);
    const backend = createOpenCodeBackend({ supervisor: o.supervisor });
    o.s.status = 500;
    const listed = (currentOnly?: boolean) =>
      backend.listModels({ cwd: FAKE_CWD, currentOnly }).then(
        (models) => models.map((model) => model.id),
        () => "refused",
      );
    expect(await listed()).toEqual(idsOf([FREE]));
    expect(await listed(true)).toBe("refused");
  });
});

describe("one load for all who ask", () => {
  it("shares one read between askers at the same time, and reads again for the next", async () => {
    const o = await office([FREE]);
    const before = o.reads();
    o.s.rows = [FREE, PAID];
    o.s.hold = true;
    const askers = [o.list(), o.list(true), o.current(), o.current()];
    await o.quiet();
    expect(o.reads()).toBe(before + 1);
    await o.answer();
    for (const asker of askers)
      expect(asker.value).toEqual(idsOf([FREE, PAID]));
    o.s.hold = false;
    const next = o.list();
    await o.quiet();
    expect(next.value).toEqual(idsOf([FREE, PAID]));
    expect(o.reads()).toBe(before + 2);
  });

  it("joins a load that waits for a loss, with its confirm time", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const first = o.list(true);
    await o.pass(CONFIRM - 2 * POLL);
    const second = o.list(true);
    await o.pass(3 * POLL);
    expect(first.value).toEqual(idsOf([FREE]));
    expect(second.value).toEqual(idsOf([FREE]));
  });

  it("joins the first load of a server that still runs", async () => {
    const o = await office([]);
    o.s.rows = [FREE];
    o.s.hold = true;
    const turn = o.keep();
    await o.quiet();
    const check = o.list(true);
    await o.quiet();
    expect(o.reads()).toBe(1);
    await o.answer();
    expect(turn.value).toEqual(idsOf([FREE]));
    expect(check.value).toEqual(idsOf([FREE]));
  });

  it("never puts an old server's list in the place of the new server's", async () => {
    const o = await office([FREE]);
    o.s.rows = [FREE, OWN];
    o.s.hold = true;
    const check = o.list(true);
    await o.quiet();
    expect(o.heldReads()).toBe(1);
    o.s.serverKey = "server-2";
    o.s.rows = [FREE, PAID];
    o.s.hold = false;
    expect(await o.kept()).toEqual(idsOf([FREE, PAID]));
    await o.answer();
    expect(check.value).toBeInstanceOf(Error);
    expect(await o.kept()).toEqual(idsOf([FREE, PAID]));
    expect(ids(o.listed())).toEqual(idsOf([FREE, PAID]));
  });

  it("stops the wait for a loss when the server is replaced", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const check = o.list(true);
    await o.pass(2 * POLL);
    expect(check.value).toBe("pending");
    o.s.serverKey = "server-2";
    await o.pass(2 * POLL);
    expect(check.value).toBeInstanceOf(Error);
    const reads = o.reads();
    await o.pass(CONFIRM);
    expect(o.reads()).toBe(reads);
  });
});

describe("the list for a failed turn", () => {
  it("answers with one read and no wait for a loss, and brings the kept list up to date after it", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const turn = o.current();
    await o.quiet();
    expect(turn.value).toEqual(idsOf([FREE]));
    expect(await o.kept()).toEqual(idsOf([FREE, OWN]));
    await o.pass(CONFIRM + POLL);
    expect(await o.kept()).toEqual(idsOf([FREE]));
  });

  it("reads for itself while a load waits for a loss", async () => {
    const o = await office([FREE, OWN]);
    o.s.rows = [FREE];
    const check = o.list(true);
    await o.pass(POLL / 2);
    expect(check.value).toBe("pending");
    // The turn fails now, on a list that changed after the load's last read.
    o.s.rows = [FREE, PAID];
    const turn = o.current();
    await o.quiet();
    expect(turn.value).toEqual(idsOf([FREE, PAID]));
  });

  it("rejects on a list that does not load, and keeps the last one", async () => {
    const o = await office([FREE]);
    o.s.status = 500;
    const turn = o.current();
    await o.quiet();
    expect(turn.value).toBeInstanceOf(Error);
    expect(await o.kept()).toEqual(idsOf([FREE]));
  });
});

describe("what a server ever listed", () => {
  it("has the models that went since, each with its last row, and starts again with a new server", async () => {
    const o = await office([FREE, FREE_TWO, PAID], KEY);
    // The one that stays is paid from now on, the other two are gone.
    o.s.rows = [modelRow("opencode", "free"), OWN];
    const check = o.list(true);
    await o.pass(CONFIRM + POLL);
    expect(check.value).toEqual(idsOf([FREE, OWN]));
    const isFree = () =>
      Object.fromEntries(
        o.listed().map((model) => [model.id, model.isFree === true]),
      );
    expect(isFree()).toEqual({
      "opencode/free": false,
      "opencode/free-two": true,
      "opencode/paid": false,
      "own/llama": false,
    });
    o.s.serverKey = "server-2";
    o.s.rows = [FREE];
    await o.kept();
    expect(isFree()).toEqual({ "opencode/free": true });
  });
});
