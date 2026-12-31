// Web Push store (server/web-push-store.ts).
//
// Pins: the VAPID key pair is made once, on first use, and saved; a device
// belongs to one member and moves to whoever saves its endpoint last;
// removal is per member; a bad file is moved aside and an unreadable one
// makes the store refuse; only https endpoints of browser push services
// and well-formed keys are accepted; a member's rings (task e1479b89) start at
// their first device and never cost the file its devices or keys.

import { describe, it, expect, afterEach } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createWebPushFilePersistence,
  createWebPushStore,
  isPushRelay,
  parsePushDeviceInput,
  PushDeviceNotReplacedError,
  PushDeviceRefusedError,
  WebPushUnavailableError,
  type PushDeviceInput,
} from "./web-push-store.ts";
import { pushDeviceId } from "../shared/web-push.ts";

const P256DH =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

const device = (n: number): PushDeviceInput => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`,
  p256dh: P256DH,
  auth: AUTH,
  label: `Device ${n}`,
});

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "web-push-store-"));
  dirs.push(d);
  return join(d, "web-push.json");
}

describe("web push store: keys", () => {
  it("makes one key pair on first use, saves it 0600, and reloads it", async () => {
    const path = tmp();
    const store = createWebPushStore(createWebPushFilePersistence(path));
    const [a, b] = await Promise.all([store.vapid(), store.vapid()]);
    expect(a).toEqual(b);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const again = createWebPushStore(createWebPushFilePersistence(path));
    expect(await again.vapid()).toEqual(a);
  });
});

describe("web push store: devices", () => {
  it("keeps each member's devices apart, across a reload", async () => {
    const path = tmp();
    const store = createWebPushStore(createWebPushFilePersistence(path));
    const one = await store.upsert("u-a", device(1));
    await store.upsert("u-b", device(2));
    expect(one.id).toBe(await pushDeviceId(device(1).endpoint));
    expect(store.list("u-a").map((d) => d.label)).toEqual(["Device 1"]);
    // Another member cannot remove it.
    expect(store.remove("u-b", one.id)).toBe(false);
    expect(store.list("u-a")).toHaveLength(1);
    expect(store.remove("u-a", one.id)).toBe(true);
    expect(store.list("u-a")).toHaveLength(0);
    expect(store.list("u-b")).toHaveLength(1);
    // Saved: a fresh store reads the same devices.
    const again = createWebPushStore(createWebPushFilePersistence(path));
    expect(again.list("u-b")).toEqual(store.list("u-b"));
  });

  it("moves an endpoint to the member who saved it last", async () => {
    const store = createWebPushStore(createWebPushFilePersistence(tmp()));
    await store.upsert("u-a", device(1));
    await store.upsert("u-b", device(1));
    expect(store.list("u-a")).toHaveLength(0);
    expect(store.list("u-b")).toHaveLength(1);
  });
});

describe("web push store: rings", () => {
  const open = (path: string, now: { t: number }) =>
    createWebPushStore(createWebPushFilePersistence(path), () => now.t);

  it("start at the member's first device, stay with the next ones, and start again after the last one went", async () => {
    const path = tmp();
    const now = { t: 100 };
    const store = open(path, now);
    expect(store.ring("u-a")).toBeNull();
    const one = await store.upsert("u-a", device(1));
    expect(store.ring("u-a")).toEqual({ since: 100 });
    now.t = 200;
    store.saveRing("u-a", 150, ["q1", "q2"]);
    const two = await store.upsert("u-a", device(2));
    const rang = { since: 100, lastRingAt: 150, rang: ["q1", "q2"] };
    expect(store.ring("u-a")).toEqual(rang);
    // Saved.
    expect(open(path, now).ring("u-a")).toEqual(rang);

    store.remove("u-a", one.id);
    expect(store.ring("u-a")).toEqual(rang);
    store.drop(two.id);
    now.t = 300;
    await store.upsert("u-a", device(3));
    expect(store.ring("u-a")).toEqual({ since: 300 });

    // The device goes to another member, who saves it last.
    now.t = 400;
    await store.upsert("u-b", device(3));
    expect(store.ring("u-b")).toEqual({ since: 400 });
    now.t = 500;
    await store.upsert("u-a", device(4));
    expect(store.ring("u-a")).toEqual({ since: 500 });
  });

  it("at the boot, a member with a device and no entry starts then, and no other entry changes", async () => {
    const path = tmp();
    const now = { t: 100 };
    const store = open(path, now);
    await store.upsert("u-a", device(1));
    await store.upsert("u-a", device(2));
    store.saveRing("u-a", 150, ["q1"]);
    await store.upsert("u-b", device(3));
    expect(store.memberIds().sort()).toEqual(["u-a", "u-b"]);
    expect(store.ring("u-b")).toEqual({ since: 100 });
    // A file of a release from before rings had no entry for u-b.
    const file = JSON.parse(readFileSync(path, "utf-8"));
    delete file.rings["u-b"];
    writeFileSync(path, JSON.stringify(file));

    now.t = 900;
    const next = open(path, now);
    expect(next.ring("u-b")).toBeNull();
    next.startRings();
    expect(next.ring("u-b")).toEqual({ since: 900 });
    expect(next.ring("u-a")).toEqual({
      since: 100,
      lastRingAt: 150,
      rang: ["q1"],
    });
    expect(next.ring("u-none")).toBeNull();
    next.saveRing("u-none", 900, ["q1"]);
    expect(next.ring("u-none")).toBeNull();
  });

  it("a bad entry reads as none, and costs neither the devices nor the keys nor the good entries", async () => {
    const path = tmp();
    const now = { t: 100 };
    const store = open(path, now);
    const keys = await store.vapid();
    for (const [i, id] of ["u-a", "u-b", "u-c", "u-d", "u-e"].entries())
      await store.upsert(id, device(i));
    const file = JSON.parse(readFileSync(path, "utf-8"));
    const bad = {
      "u-a": { since: "100" },
      "u-b": { since: 100, lastRingAt: "150" },
      "u-c": { since: 100, rang: [1] },
      "u-d": null,
    };
    for (const rings of [
      { ...bad, "u-e": { since: 100 } },
      "nonsense",
      ["u-a"],
      null,
    ]) {
      writeFileSync(path, JSON.stringify({ ...file, rings }));
      const next = open(path, now);
      expect(await next.vapid()).toEqual(keys);
      expect(next.memberIds()).toHaveLength(5);
      for (const id of Object.keys(bad)) expect(next.ring(id)).toBeNull();
      expect(next.ring("u-e")).toEqual(
        rings !== null && typeof rings === "object" && "u-e" in rings
          ? { since: 100 }
          : null,
      );
      // The next save works, and the member starts again.
      now.t = 700;
      next.startRings();
      expect(open(path, now).ring("u-a")).toEqual({ since: 700 });
    }
  });

  it("a removed member leaves no entry, with a device or without one", async () => {
    const path = tmp();
    const store = open(path, { t: 100 });
    const one = await store.upsert("u-a", device(1));
    await store.upsert("u-b", device(2));
    store.saveRing("u-a", 150, ["q1"]);
    expect(readFileSync(path, "utf-8")).toContain("q1");
    store.remove("u-a", one.id);
    store.removeMember("u-a");
    store.removeMember("u-b");
    expect(readFileSync(path, "utf-8")).not.toMatch(/u-a|u-b|q1/);
  });
});

describe("web push store: a caller who loses the right while the save waits", () => {
  it("saves nothing, and a device of before stays as it was", async () => {
    const store = createWebPushStore(createWebPushFilePersistence(tmp()));
    let allowed = true;
    const before = await store.upsert("u-a", device(1), () => allowed);
    // The save waits for the hash of the endpoint.
    const same = store.upsert("u-b", device(1), () => allowed);
    const other = store.upsert("u-a", device(2), () => allowed);
    allowed = false;
    for (const saving of [same, other])
      expect(
        await saving.then(
          () => "saved",
          () => "refused",
        ),
      ).toBe("refused");
    expect(store.list("u-a")).toEqual([before]);
    expect(store.list("u-b")).toEqual([]);
  });
});

// A phone in our app (internal-docs/mobile-apps.md, section 7).
describe("web push store: a phone whose address is dead", () => {
  const DAYS_90 = 90 * 24 * 60 * 60_000;
  const phone = (n: number): PushDeviceInput => ({
    ...device(n),
    endpoint: `https://push.isomux.com/send/phone-${n}`,
  });

  // A store whose writes are counted, on a clock the test moves.
  function open() {
    const path = tmp();
    const files = createWebPushFilePersistence(path);
    const at = { now: 1_000, writes: 0, full: false };
    const make = () =>
      createWebPushStore(
        {
          ...files,
          save(file) {
            if (at.full) throw new Error("disk full");
            at.writes++;
            files.save(file);
          },
        },
        () => at.now,
      );
    const store = make();
    // A phone of this member that ended now.
    const ended = async (userId: string, n: number) => {
      const { id } = await store.upsert(userId, phone(n));
      store.end(id);
      return id;
    };
    const all = (userId: string) => store.listAll(userId).map((d) => d.id);
    const live = (userId: string) => store.list(userId).map((d) => d.id);
    return { path, at, store, make, ended, all, live };
  }

  it("counts as removed, and only the full list has it, for 90 days", async () => {
    const { path, at, store, make, all } = open();
    const one = await store.upsert("u-a", phone(1));
    const two = await store.upsert("u-b", phone(2));
    store.setFailure(one.id, "unreachable");
    store.end(one.id);

    for (const now of [store, make()]) {
      expect(now.list("u-a")).toEqual([]);
      expect(now.get(one.id)).toBeNull();
      expect(now.memberIds()).toEqual(["u-b"]);
      expect(now.listAll("u-a")).toEqual([{ ...one, endedAt: 1_000 }]);
      expect(now.listAll("u-b")).toEqual([two]);
    }

    // A message that ran beside the one that ended it changes nothing.
    at.now = 5_000;
    store.end(one.id);
    for (const failure of ["unreachable", null] as const) {
      store.setFailure(one.id, failure);
      expect(store.listAll("u-a")).toEqual([{ ...one, endedAt: 1_000 }]);
    }

    at.now = 1_000 + DAYS_90 - 1;
    expect(all("u-a")).toEqual([one.id]);
    at.now = 1_000 + DAYS_90 + 1;
    expect(all("u-a")).toEqual([]);
    expect(make().listAll("u-a")).toEqual([]);
    // Any next write takes it off the disk.
    expect(readFileSync(path, "utf-8")).toContain(one.endpoint);
    store.setFailure(two.id, "rejected");
    expect(readFileSync(path, "utf-8")).not.toContain(one.endpoint);
  });

  it("goes with a removal of the device or of the member's devices", async () => {
    const { path, at, store, ended, all } = open();
    const one = await ended("u-a", 1);
    expect(store.remove("u-b", one)).toBe(false);
    expect(store.remove("u-a", one)).toBe(true);
    expect(store.remove("u-a", one)).toBe(false);
    expect(all("u-a")).toEqual([]);

    // Also when nothing else of the member is left.
    const two = await ended("u-a", 2);
    store.removeMember("u-a");
    expect(all("u-a")).toEqual([]);
    expect(readFileSync(path, "utf-8")).not.toContain("phone-2");
    // So a phone that was signed out does not swap itself in again.
    at.writes = 0;
    expect(
      await store
        .upsert("u-a", { ...phone(3), replaces: two })
        .catch((err: unknown) => err),
    ).toBeInstanceOf(PushDeviceNotReplacedError);
    expect(at.writes).toBe(0);
  });

  it("does not count as the member's first device", async () => {
    const { at, store, ended } = open();
    await ended("u-a", 1);
    at.now = 2_000;
    await store.upsert("u-a", phone(2));
    expect(store.ring("u-a")).toEqual({ since: 2_000 });

    // At the boot too: with only ended ones, the rings do not start.
    await ended("u-b", 3);
    const { path, make } = open();
    writeFileSync(
      path,
      JSON.stringify({ devices: store.listAll("u-b"), rings: {} }),
    );
    const next = make();
    next.startRings();
    expect(next.listAll("u-b")).toHaveLength(1);
    expect(next.ring("u-b")).toBeNull();
  });

  describe("a new address", () => {
    // `new`: phone 9, with `replaces` as named. What u-a and u-b have after.
    // Every phone here has one secret, as one phone keeps it at a new address.
    const swaps: {
      what: string;
      before: (s: ReturnType<typeof open>) => Promise<string>;
      asked?: boolean;
      // The new one has another secret.
      stranger?: true;
      after: { a: string[]; b: string[] } | "refused";
    }[] = [
      {
        what: "takes the place of a live one",
        before: async (s) => (await s.store.upsert("u-a", phone(1))).id,
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "takes the place of an ended one",
        before: (s) => s.ended("u-a", 1),
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "takes the place of a live one, when the new one ended before",
        before: async (s) => {
          await s.ended("u-a", 9);
          return (await s.store.upsert("u-a", phone(1))).id;
        },
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "takes the place of a live one, when the new one is another member's",
        before: async (s) => {
          await s.store.upsert("u-b", phone(9));
          return (await s.store.upsert("u-a", phone(1))).id;
        },
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "is refused when the old one was never there",
        before: async () => "0123456789abcdef",
        after: "refused",
      },
      {
        what: "is refused when the old one was never there and the new one ended",
        before: async (s) => {
          await s.ended("u-a", 9);
          return "0123456789abcdef";
        },
        after: "refused",
      },
      {
        what: "is refused when the member removed the old one",
        before: async (s) => {
          const { id } = await s.store.upsert("u-a", phone(1));
          s.store.remove("u-a", id);
          return id;
        },
        after: "refused",
      },
      {
        what: "is refused when the old one ended 90 days ago",
        before: async (s) => {
          const id = await s.ended("u-a", 1);
          s.at.now += DAYS_90 + 1;
          return id;
        },
        after: "refused",
      },
      {
        what: "is refused when the old one is another member's",
        before: async () => pushDeviceId(phone(5).endpoint),
        after: "refused",
      },
      {
        what: "is refused when the old one is another member's, and an answer says that nobody pressed",
        before: async () => pushDeviceId(phone(5).endpoint),
        asked: false,
        after: "refused",
      },
      {
        what: "after a press, takes the place of another member's",
        before: async () => pushDeviceId(phone(5).endpoint),
        asked: true,
        after: { a: ["new"], b: [] },
      },
      {
        what: "after a press, takes the place of another member's ended one",
        before: async (s) => {
          const id = await pushDeviceId(phone(5).endpoint);
          s.store.end(id);
          return id;
        },
        asked: true,
        after: { a: ["new"], b: [] },
      },
      {
        // An id is no secret: the log has it.
        what: "after a press, leaves another member's device of another phone",
        before: async () => pushDeviceId(phone(5).endpoint),
        asked: true,
        stranger: true,
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "after a press, takes the place of the member's own, whatever its secret",
        before: async (s) => (await s.store.upsert("u-a", phone(1))).id,
        asked: true,
        stranger: true,
        after: { a: ["new"], b: ["other"] },
      },
      {
        what: "after a press, is saved with nothing to replace",
        before: async () => "0123456789abcdef",
        asked: true,
        after: { a: ["new"], b: ["other"] },
      },
    ];
    for (const { what, before, asked, stranger, after } of swaps)
      it(what, async () => {
        const s = open();
        const { store, at, all, live } = s;
        const names = new Map([
          [await pushDeviceId(phone(9).endpoint), "new"],
          [await pushDeviceId(phone(5).endpoint), "other"],
        ]);
        await store.upsert("u-b", phone(5));
        const replaces = await before(s);
        const was = [store.listAll("u-a"), store.listAll("u-b")];
        at.writes = 0;
        const saving = store.upsert("u-a", {
          ...phone(9),
          replaces,
          ...(asked === undefined ? {} : { asked }),
          ...(stranger ? { auth: "AAAAAAAAAAAAAAAAAAAAAA" } : {}),
        });
        if (after === "refused") {
          expect(await saving.catch((err: unknown) => err)).toBeInstanceOf(
            PushDeviceNotReplacedError,
          );
          expect([store.listAll("u-a"), store.listAll("u-b")]).toEqual(was);
          expect(at.writes).toBe(0);
          return;
        }
        expect((await saving).endedAt).toBeUndefined();
        const named = (ids: string[]) => ids.map((id) => names.get(id) ?? id);
        // Nothing of the old one stays, also no ended one.
        expect({ a: named(all("u-a")), b: named(all("u-b")) }).toEqual(after);
        expect({ a: named(live("u-a")), b: named(live("u-b")) }).toEqual(after);
        // One step: no crash between two writes can lose the phone.
        expect(at.writes).toBe(1);
      });

    it("that is in the list already changes nothing: the first answer was lost", async () => {
      const { store, at } = open();
      const old = await store.upsert("u-a", phone(1));
      const added = await store.upsert("u-a", {
        ...phone(9),
        replaces: old.id,
      });
      at.now = 7_000;
      at.writes = 0;
      for (const asked of [undefined, true])
        expect(
          await store.upsert("u-a", { ...phone(9), replaces: old.id, asked }),
        ).toEqual(added);
      expect(store.listAll("u-a")).toEqual([added]);
      expect(at.writes).toBe(0);
    });

    it("whose write fails leaves the old one", async () => {
      const { store, at } = open();
      const old = await store.upsert("u-a", phone(1));
      at.full = true;
      expect(
        await store
          .upsert("u-a", { ...phone(9), replaces: old.id })
          .catch((err: Error) => err.message),
      ).toBe("disk full");
      expect(store.listAll("u-a")).toEqual([old]);
    });

    it("with nothing to replace is saved as today, also when it had ended", async () => {
      const { store, ended, all } = open();
      const one = await ended("u-a", 1);
      const again = await store.upsert("u-a", phone(1));
      expect(again).not.toHaveProperty("endedAt");
      expect(store.list("u-a")).toEqual([again]);
      expect(all("u-a")).toEqual([one]);
    });

    it("keeps the member's rings when the old one was live, and starts them again when it had ended", async () => {
      const { store, at } = open();
      const one = await store.upsert("u-a", phone(1));
      store.saveRing("u-a", 1_500, ["q1"]);
      at.now = 2_000;
      const two = await store.upsert("u-a", { ...phone(2), replaces: one.id });
      expect(store.ring("u-a")).toEqual({
        since: 1_000,
        lastRingAt: 1_500,
        rang: ["q1"],
      });
      store.end(two.id);
      at.now = 3_000;
      await store.upsert("u-a", { ...phone(3), replaces: two.id });
      expect(store.ring("u-a")).toEqual({ since: 3_000 });
    });

    it("of a caller who lost the right is refused for that, whatever it replaces", async () => {
      const { store, at } = open();
      const old = await store.upsert("u-a", phone(1));
      at.writes = 0;
      for (const input of [
        { ...phone(9), replaces: old.id },
        { ...phone(9), replaces: "0123456789abcdef" },
        { ...phone(1), replaces: "0123456789abcdef" },
      ])
        expect(
          await store
            .upsert("u-a", input, () => false)
            .catch((err: unknown) => err),
        ).toBeInstanceOf(PushDeviceRefusedError);
      expect(at.writes).toBe(0);
    });
  });
});

describe("web push store: load posture", () => {
  it("moves a bad file aside and starts empty", async () => {
    const path = tmp();
    writeFileSync(path, "{ not json");
    const store = createWebPushStore(createWebPushFilePersistence(path));
    expect(store.list("u-a")).toEqual([]);
    expect(
      readdirSync(join(path, "..")).some((f) =>
        f.startsWith("web-push.json.corrupt-"),
      ),
    ).toBe(true);
  });

  it("refuses every call when the file cannot be read", async () => {
    const store = createWebPushStore({
      load: () => ({ kind: "unreadable" }),
      save: () => {},
      quarantine: () => true,
    });
    expect(() => store.list("u-a")).toThrow(WebPushUnavailableError);
    let err: unknown = null;
    try {
      await store.vapid();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(WebPushUnavailableError);
  });
});

describe("parsePushDeviceInput", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    endpoint: device(1).endpoint,
    keys: { p256dh: P256DH, auth: AUTH },
    label: "  Phone  ",
    ...over,
  });

  it("accepts a push service endpoint and trims the label", () => {
    const parsed = parsePushDeviceInput(body());
    expect(parsed.ok && parsed.input.label).toBe("Phone");
  });

  it("refuses endpoints outside the browser push services", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://localhost:4000/api/agents",
      "https://127.0.0.1/x",
      "https://push.apple.com.evil.example/x",
      // Look-alikes: a suffix match must stop at a dot.
      "https://xpush.apple.com/x",
      "https://evil-push.apple.com.attacker.net/x",
      "https://xpush.services.mozilla.com/x",
      "https://xnotify.windows.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      // The relay has one name.
      "https://isomux.com/send/x",
      "https://eu.push.isomux.com/send/x",
      "https://xpush.isomux.com/send/x",
      "https://push.isomux.com.evil.example/send/x",
      "https://push.isomux.com:8443/send/x",
      "http://push.isomux.com/send/x",
    ]) {
      expect([endpoint, parsePushDeviceInput(body({ endpoint })).ok]).toEqual([
        endpoint,
        false,
      ]);
    }
    for (const endpoint of [
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://push.isomux.com/send/abc",
    ]) {
      expect([endpoint, parsePushDeviceInput(body({ endpoint })).ok]).toEqual([
        endpoint,
        true,
      ]);
      expect([endpoint, isPushRelay(endpoint)]).toEqual([
        endpoint,
        endpoint === "https://push.isomux.com/send/abc",
      ]);
    }
  });

  it("takes what the new device replaces and whether the member pressed, and refuses a wrong type", () => {
    const parsed = parsePushDeviceInput(body({ replaces: "id", asked: true }));
    expect(parsed).toMatchObject({
      ok: true,
      input: { replaces: "id", asked: true },
    });
    for (const over of [
      { replaces: 1 },
      { replaces: null },
      { replaces: ["id"] },
      { asked: "true" },
      { asked: 1 },
      { asked: null },
    ])
      expect([over, parsePushDeviceInput(body(over)).ok]).toEqual([
        over,
        false,
      ]);
  });

  it("refuses malformed keys", () => {
    expect(
      parsePushDeviceInput(body({ keys: { p256dh: AUTH, auth: AUTH } })).ok,
    ).toBe(false);
    expect(
      parsePushDeviceInput(body({ keys: { p256dh: P256DH, auth: P256DH } })).ok,
    ).toBe(false);
    expect(parsePushDeviceInput(body({ keys: undefined })).ok).toBe(false);
  });
});
