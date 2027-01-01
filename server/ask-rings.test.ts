// Which asks ring a member's devices, and when (server/ask-rings.ts, task
// e1479b89).
//
// Pins: an ask rings once it is due, and only while it is open and unseen.
// "once": a ring silences the later asks until what was due at that ring is
// seen or closed, or until the quiet time ends, which rings by itself; a P0
// ask always rings. "every": each ask rings. A ring counts only when a
// device took it. A restart loses no ring and repeats none. What was open
// before the member's first device neither rings nor silences. A permission
// wait counts as an ask of the members who started the turn.
//
// Seam: a fake clock and timers, a fake send, and the real store on a file
// in memory, so a "restart" is a new store and service on the same file.

import { afterEach, describe, expect, it } from "bun:test";
import {
  ASK_RING_DELAY_MS,
  ASK_RING_QUIET_MS,
  ASK_RING_RETRY_MS,
  createAskRings,
  RING_TAG_PREFIX,
  type AskRingsService,
  type PermissionWait,
} from "./ask-rings.ts";
import {
  createWebPushStore,
  type WebPushPersistence,
  type WebPushStore,
} from "./web-push-store.ts";
import type { PushPayload } from "./web-push-delivery.ts";
import type { AskRingMode } from "../shared/contract-shapes.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import { browserDevice } from "./test-support/web-push-receiver.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ME = "u-morgan";
const YOU = "u-mia";

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
};

function fakeTime(start = 1_000_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    scheduler: {
      setTimeout(fn: () => void, ms: number) {
        const id = ++seq;
        timers.set(id, { at: t + Math.max(0, ms), fn });
        return id;
      },
      clearTimeout(id: unknown) {
        timers.delete(id as number);
      },
    },
    pending: () => timers.size,
    // The office is down: its timers are gone, the time goes on.
    crash: () => timers.clear(),
    async advance(ms: number) {
      const end = t + ms;
      // A timer that arms itself again for the same moment would never end.
      for (let fired = 0; ; fired++) {
        if (fired > 1000) throw new Error("the timers spin");
        await settle();
        const due = [...timers.entries()]
          .filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = Math.max(t, due[1].at);
        due[1].fn();
      }
      t = end;
      await settle();
    },
  };
}

interface Ask {
  id: string;
  openedAt: number;
  urgent: boolean;
}

let running: AskRingsService[] = [];
afterEach(() => {
  for (const s of running) s.stop();
  running = [];
});

async function setup(
  opts: { mode?: AskRingMode; device?: boolean; members?: string[] } = {},
) {
  const time = fakeTime();
  const t0 = time.now();
  const members = opts.members ?? [ME];
  let file: string | null = null;
  const persistence: WebPushPersistence = {
    load: () =>
      file === null
        ? { kind: "missing" }
        : { kind: "data", value: JSON.parse(file) },
    save: (next) => void (file = JSON.stringify(next)),
    quarantine: () => true,
  };
  const asks = new Map<string, Ask[]>();
  const seen = new Map<string, string[]>();
  const mode = new Map<string, AskRingMode>();
  const rings: { at: number; userId: string; payload: PushPayload }[] = [];
  const world = {
    store: null as unknown as WebPushStore,
    service: null as unknown as AskRingsService,
    // What the devices answer; a test may hold it.
    accept: async (): Promise<boolean> => true,
    reaches: (_userId: string, _roomId: string) => true,
  };
  const boot = () => {
    world.store = createWebPushStore(persistence, time.now);
    world.service = createAskRings({
      members: () => world.store.memberIds(),
      store: world.store,
      asks: (userId) => asks.get(userId) ?? [],
      askText: (userId, id) =>
        asks.get(userId)?.some((a) => a.id === id)
          ? { title: `Subject ${id}`, footer: "Ops · Bot" }
          : null,
      seen: (userId) => seen.get(userId) ?? [],
      mode: (userId) => mode.get(userId) ?? opts.mode ?? "once",
      waitReaches: (userId, roomId) => world.reaches(userId, roomId),
      roomName: (id) => (id === "room-a" ? "Ops" : null),
      translator: () => translatorFor("en").t,
      send: async (userId, payload) => {
        rings.push({ at: time.now() - t0, userId, payload });
        return world.accept();
      },
      now: time.now,
      scheduler: time.scheduler,
    });
    running.push(world.service);
    world.service.start();
  };
  const turnOn = async (userId: string, n = 1) => {
    await world.store.upsert(userId, (await browserDevice(n)).input);
    world.service.refresh([userId]);
  };
  boot();
  if (opts.device !== false)
    for (const [i, m] of members.entries()) await turnOn(m, i + 1);
  return {
    world,
    time,
    rings,
    turnOn,
    open(id: string, urgent = false, userId = ME) {
      const list = asks.get(userId) ?? [];
      asks.set(userId, [...list, { id, openedAt: time.now(), urgent }]);
      world.service.refresh([userId]);
    },
    // Answered, dismissed or withdrawn.
    close(id: string, userId = ME) {
      asks.set(
        userId,
        (asks.get(userId) ?? []).filter((a) => a.id !== id),
      );
      world.service.refresh([userId]);
    },
    raise(id: string, userId = ME) {
      asks.set(
        userId,
        (asks.get(userId) ?? []).map((a) =>
          a.id === id ? { ...a, urgent: true } : a,
        ),
      );
      world.service.refresh([userId]);
    },
    look(...keys: string[]) {
      seen.set(ME, [...(seen.get(ME) ?? []), ...keys]);
    },
    setMode(next: AskRingMode) {
      mode.set(ME, next);
      world.service.refresh([ME]);
    },
    wait(wait: Partial<PermissionWait> | null, agentId = "a1") {
      world.service.setPermissionWait(
        agentId,
        wait && {
          agentName: "Scout",
          roomId: "room-a",
          interactionId: "p1",
          memberIds: [ME],
          ...wait,
        },
      );
    },
    // The office stops for `down` ms and starts again on the same file.
    async restart(down = 0) {
      world.service.stop();
      time.crash();
      await time.advance(down);
      boot();
    },
    // Each ring so far: minutes from the start, and the item it names.
    log: () =>
      rings.map(
        (r) =>
          `${r.at / MIN} ${r.payload.tag?.slice(RING_TAG_PREFIX.length) ?? "no tag"}`,
      ),
  };
}

const D = ASK_RING_DELAY_MS / MIN;
const Q = ASK_RING_QUIET_MS / MIN;
const R = ASK_RING_RETRY_MS / MIN;

describe("ask rings: one ask", () => {
  it("rings when it is due, not before, and opens that ask in the Inbox", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(ASK_RING_DELAY_MS - 1);
    expect(w.log()).toEqual([]);
    await w.time.advance(1);
    expect(w.log()).toEqual([`${D} q1`]);
    const { payload } = w.rings[0];
    expect(payload.title).toBe("Subject q1");
    expect(payload.body).toBe("Ops · Bot");
    expect(payload.url).toBe("/inbox/asks/q1");
    expect(payload.renotify).toBe(true);
    // A page's tag starts with "ask:": the service worker tells them apart.
    expect(payload.tag).toBe("ring:q1");
    // It does not ring again, however long it waits.
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.log()).toEqual([`${D} q1`]);
  });

  it("stays silent when it is seen or closed before it is due, and then silences nothing", async () => {
    for (const mode of ["once", "every"] as const) {
      const w = await setup({ mode });
      w.open("seen");
      w.open("closed");
      await w.time.advance(MIN);
      w.look("seen");
      w.close("closed");
      await w.time.advance(MIN);
      w.open("q1");
      await w.time.advance(ASK_RING_DELAY_MS);
      expect([mode, w.log()]).toEqual([mode, [`${2 + D} q1`]]);
    }
  });
});

describe("ask rings: once", () => {
  it("a ring silences the later asks, and one ring ends the silence when the quiet time is over", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    w.open("q3");
    // The first ring was at D; one ms before the quiet time ends.
    await w.time.advance(ASK_RING_QUIET_MS + ASK_RING_DELAY_MS - 20 * MIN - 1);
    expect(w.log()).toEqual([`${D} q1`]);
    // No new ask comes: the end of the quiet time rings by itself, names the
    // newest ask and counts the others.
    await w.time.advance(1);
    expect(w.log()).toEqual([`${D} q1`, `${D + Q} q3`]);
    expect(w.rings[1].payload.body).toContain("2");
    expect(w.rings[1].payload.body).toContain("Ops · Bot");
    // All three were due at that ring: none rings again.
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.rings).toHaveLength(2);
  });

  it("rings for the next ask once the asks of the last ring are seen or closed", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.look("q1");
    w.open("q2");
    await w.time.advance(10 * MIN);
    w.close("q2");
    w.open("q3");
    await w.time.advance(10 * MIN);
    expect(w.log()).toEqual([`${D} q1`, `${10 + D} q2`, `${20 + D} q3`]);
  });

  it("an answer to the ask that silences rings nothing by itself; the next ask then counts the silenced one", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    // The member answers q1 in its chat: they are at the screen.
    w.close("q1");
    await w.time.advance(10 * MIN);
    expect(w.log()).toEqual([`${D} q1`]);
    w.open("q3");
    await w.time.advance(ASK_RING_DELAY_MS);
    expect(w.log()).toEqual([`${D} q1`, `${30 + D} q3`]);
    expect(w.rings[1].payload.body).toContain("1");
  });

  it("a P0 ask rings through the silence, and its ring stands for the asks it counts", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    w.open("p0", true);
    await w.time.advance(ASK_RING_DELAY_MS);
    expect(w.log()).toEqual([`${D} q1`, `${20 + D} p0`]);
    expect(w.rings[1].payload.body).toContain("2");
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.rings).toHaveLength(2);
  });

  it("a silenced ask rings at once when it becomes P0", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    w.raise("q2");
    await w.time.advance(MIN);
    expect(w.log()).toEqual([`${D} q1`, "20 q2"]);
  });
});

describe("ask rings: every", () => {
  it("each ask rings when it is due, and the quiet time means nothing", async () => {
    const w = await setup({ mode: "every" });
    w.open("q1");
    await w.time.advance(MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    w.open("q3");
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.log()).toEqual([`${D} q1`, `${1 + D} q2`, `${11 + D} q3`]);
  });

  it("a change from once to every rings once for what was silenced", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    w.open("q3");
    await w.time.advance(10 * MIN);
    expect(w.log()).toEqual([`${D} q1`]);
    w.setMode("every");
    await w.time.advance(10 * MIN);
    expect(w.rings).toHaveLength(2);
    expect(w.rings[1].at).toBe(20 * MIN);
  });
});

// Task 04db1d0c.
describe("ask rings: only P0 asks and permission waits", () => {
  it("rings for each of them and for no other ask, and no ring holds the next one back", async () => {
    const w = await setup({ mode: "urgent" });
    w.open("q1");
    await w.time.advance(MIN);
    w.open("p0", true);
    await w.time.advance(MIN);
    w.wait({});
    await w.time.advance(MIN);
    w.open("p0b", true);
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.log()).toEqual([
      `${1 + D} p0`,
      `${2 + D} permission:p1`,
      `${3 + D} p0b`,
    ]);
    // A plain ask is not even counted beside them.
    expect(w.rings[0].payload.body).toBe("Ops · Bot");
  });

  it("an ask that becomes P0 rings", async () => {
    const w = await setup({ mode: "urgent" });
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.raise("q1");
    await w.time.advance(MIN);
    expect(w.log()).toEqual(["10 q1"]);
  });
});

describe("ask rings: off", () => {
  it("nothing rings, not a P0 ask and not a permission wait; on again, one ring names what still waits", async () => {
    const w = await setup({ mode: "off" });
    w.open("q1");
    w.open("p0", true);
    w.wait({});
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.log()).toEqual([]);
    expect(w.time.pending()).toBe(0);
    w.close("p0");
    w.wait(null);
    w.setMode("once");
    await w.time.advance(MIN);
    expect(w.rings.map((r) => r.payload.tag)).toEqual(["ring:q1"]);
  });
});

// An iPhone fetches a ring later and asks again if it still waits.
describe("ask rings: a ring that a phone has not fetched yet", () => {
  it("waits no more once the member's choice leaves its item out", async () => {
    const w = await setup({ mode: "every" });
    w.open("q1");
    w.open("p0", true);
    w.wait({});
    await w.time.advance(HOUR);
    const waits = () =>
      ["ring:q1", "ring:p0", "ring:permission:p1"].filter((tag) =>
        w.world.service.waits(ME, tag),
      );
    expect(waits()).toHaveLength(3);
    w.setMode("once");
    expect(waits()).toHaveLength(3);
    w.setMode("urgent");
    expect(waits()).toEqual(["ring:p0", "ring:permission:p1"]);
    w.setMode("off");
    expect(waits()).toEqual([]);
  });
});

describe("ask rings: the send", () => {
  it("a ring that no device took silences nothing, and is tried again until one does", async () => {
    const w = await setup();
    w.world.accept = async () => false;
    w.open("p0", true);
    await w.time.advance(MIN);
    // Not held back by the ring that failed. The P0 ask is still the name.
    w.open("q2");
    await w.time.advance(MIN * (D + 1));
    expect(w.log()).toEqual([`${D} p0`, `${1 + D} p0`]);
    w.world.accept = async () => true;
    await w.time.advance(ASK_RING_RETRY_MS);
    expect(w.log().slice(2)).toEqual([`${1 + D + R} p0`]);
    await w.time.advance(3 * ASK_RING_QUIET_MS);
    expect(w.rings).toHaveLength(3);
  });

  it("an ask that comes due during a send keeps its own ring", async () => {
    const w = await setup({ mode: "every" });
    let done = (_ok: boolean) => {};
    w.world.accept = () => new Promise((r) => (done = r));
    w.open("q1");
    await w.time.advance(MIN);
    w.open("q2");
    await w.time.advance(ASK_RING_DELAY_MS);
    // One send at a time: the second check waits for the first.
    expect(w.log()).toEqual([`${D} q1`]);
    w.world.accept = async () => true;
    done(true);
    await w.time.advance(MIN);
    expect(w.rings.map((r) => r.payload.tag)).toEqual(["ring:q1", "ring:q2"]);
  });

  it("an ask that comes due during a send rings after it, once the asks of that ring are seen", async () => {
    const w = await setup();
    let done = (_ok: boolean) => {};
    w.world.accept = () => new Promise((r) => (done = r));
    w.open("q1");
    await w.time.advance(MIN);
    w.open("q2");
    await w.time.advance(MIN);
    expect(w.log()).toEqual([`${D} q1`]);
    w.look("q1");
    await w.time.advance(MIN);
    w.world.accept = async () => true;
    done(true);
    await w.time.advance(MIN);
    expect(w.log()).toEqual([`${D} q1`, `${1 + D} q2`]);
  });

  it("names the open rings, so a device can clear the others", async () => {
    const w = await setup({ mode: "every" });
    w.open("q1");
    w.open("other");
    w.look("other");
    await w.time.advance(5 * MIN);
    w.open("q2");
    await w.time.advance(5 * MIN);
    // Seen, but still open: its notification stays.
    w.look("q2");
    w.close("q1");
    // The record of what rang outlives a restart.
    await w.restart();
    w.open("q3");
    await w.time.advance(5 * MIN);
    expect(w.rings.map((r) => [...(r.payload.open ?? [])].sort())).toEqual([
      ["ring:q1"],
      ["ring:q1", "ring:q2"],
      ["ring:q2", "ring:q3"],
    ]);
  });
});

describe("ask rings: restarts and devices", () => {
  it("an ask that came due while the office was down rings at the boot", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(MIN);
    await w.restart(5 * MIN);
    await w.time.advance(MIN);
    expect(w.log()).toEqual(["6 q1"]);
  });

  it("a restart keeps the silence and its end", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    await w.restart(MIN);
    await w.time.advance(HOUR);
    expect(w.log()).toEqual([`${D} q1`]);
    await w.time.advance(ASK_RING_QUIET_MS);
    expect(w.log()).toEqual([`${D} q1`, `${D + Q} q2`]);
  });

  it("what was open before the first device neither rings nor silences, and nothing is sent with no device", async () => {
    const w = await setup({ device: false });
    w.open("old");
    await w.time.advance(HOUR);
    expect(w.rings).toEqual([]);
    await w.turnOn(ME);
    await w.time.advance(HOUR);
    expect(w.rings).toEqual([]);
    w.open("q1");
    await w.time.advance(ASK_RING_DELAY_MS);
    expect(w.log()).toEqual([`${120 + D} q1`]);
  });

  it("each member has their own rings, marks and silence", async () => {
    const w = await setup({ members: [ME, YOU] });
    w.open("mine");
    await w.time.advance(10 * MIN);
    w.open("yours", false, YOU);
    w.open("mine2");
    await w.time.advance(10 * MIN);
    expect(w.rings.map((r) => [r.userId, r.payload.tag])).toEqual([
      [ME, "ring:mine"],
      [YOU, "ring:yours"],
    ]);
  });

  it("a stop ends the timers", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(MIN);
    expect(w.time.pending()).toBeGreaterThan(0);
    w.world.service.stop();
    expect(w.time.pending()).toBe(0);
    await w.time.advance(HOUR);
    expect(w.rings).toEqual([]);
  });
});

describe("ask rings: permission waits", () => {
  it("rings the members who started the turn and can still see the room", async () => {
    const w = await setup({ members: [ME, YOU, "u-pat"] });
    w.world.reaches = (userId, roomId) =>
      roomId === "room-a" && userId !== "u-pat";
    w.wait({ memberIds: [ME, "u-pat"] });
    await w.time.advance(ASK_RING_DELAY_MS - 1);
    expect(w.rings).toEqual([]);
    // The same wait again starts no new clock.
    w.wait({ memberIds: [ME, "u-pat"] });
    // Another change arms every member again.
    w.world.service.refresh([ME, YOU, "u-pat"]);
    await w.time.advance(1);
    expect(w.rings.map((r) => r.userId)).toEqual([ME]);
    const { payload } = w.rings[0];
    expect(payload.title).toContain("Scout");
    expect(payload.body).toContain("Ops");
    expect(payload.tag).toBe("ring:permission:p1");
    expect(payload.url).toBe("/inbox/asks");
    await w.time.advance(HOUR);
    expect(w.rings).toHaveLength(1);
  });

  it("an answered or seen wait stays silent; a wait of an engine with no card has no mark to read", async () => {
    const w = await setup();
    w.wait({ interactionId: "answered" });
    await w.time.advance(MIN);
    w.wait(null);
    await w.time.advance(HOUR);
    w.wait({ interactionId: "seen" });
    w.look("permission:seen");
    await w.time.advance(HOUR);
    expect(w.rings).toEqual([]);
    // The Inbox marks such a wait by its agent, and that mark never goes
    // away: it must not silence the agent's later waits.
    w.look("permission:a1");
    w.wait(null);
    w.wait({ interactionId: null });
    await w.time.advance(ASK_RING_DELAY_MS);
    expect(w.log()).toEqual([`${121 + D} permission:a1`]);
  });

  it("counts as an ask in the silence, both ways", async () => {
    const w = await setup();
    w.open("q1");
    await w.time.advance(10 * MIN);
    w.wait({});
    await w.time.advance(10 * MIN);
    expect(w.log()).toEqual([`${D} q1`]);
    w.look("q1");
    // The next wait of the agent, a new card.
    w.wait({ interactionId: "p2" });
    await w.time.advance(10 * MIN);
    w.open("q2");
    await w.time.advance(10 * MIN);
    expect(w.log()).toEqual([`${D} q1`, `${20 + D} permission:p2`]);
  });
});
