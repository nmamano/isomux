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
  parsePhoneInput,
  parsePushDeviceInput,
  toPushDevice,
  WebPushUnavailableError,
  type PhoneInput,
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

// Task 04db1d0c. The list tells our phone app from a browser.
describe("web push store: what holds the registration", () => {
  const at = (endpoint: string): PushDeviceInput => ({
    ...device(1),
    endpoint,
  });

  it("says what the page said, and for an entry from before that only what its address tells", async () => {
    const path = tmp();
    const store = createWebPushStore(createWebPushFilePersistence(path));
    await store.upsert("u-a", { ...device(1), kind: "app" });
    await store.upsert("u-a", { ...device(2), kind: "browser" });
    // No word of the page: an entry of an older release.
    await store.upsert("u-a", device(3));
    for (const endpoint of [
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ])
      await store.upsert("u-a", at(endpoint));
    await store.savePhone("u-a", "s-1", {
      secretHash: "a".repeat(43),
      label: "iPhone",
    });
    const again = createWebPushStore(createWebPushFilePersistence(path));
    expect(
      [...again.list("u-a"), ...again.phones("u-a")].map(
        (r) => toPushDevice(r).kind ?? "unknown",
      ),
    ).toEqual([
      "app",
      "browser",
      // At Google: Chrome, or our Android app.
      "unknown",
      "browser",
      "browser",
      "browser",
      "app",
    ]);
  });

  // The push service may not know a new device for some minutes, so createdAt
  // decides if a refusal drops it (server/web-push-delivery.ts).
  it("a save of the same registration keeps its age, and one with new keys or of another member starts again", async () => {
    const now = { t: 100 };
    const store = createWebPushStore(
      createWebPushFilePersistence(tmp()),
      () => now.t,
    );
    await store.upsert("u-a", device(1));
    now.t = 200;
    const marked = await store.upsert("u-a", { ...device(1), kind: "app" });
    expect([marked.createdAt, toPushDevice(marked).kind]).toEqual([100, "app"]);
    now.t = 300;
    const auth = "AAAAAAAAAAAAAAAAAAAAAA";
    const keys = await store.upsert("u-a", { ...device(1), auth });
    expect(keys.createdAt).toBe(300);
    now.t = 400;
    const theirs = await store.upsert("u-b", { ...device(1), auth });
    expect(theirs.createdAt).toBe(400);
  });
});

describe("web push store: iPhones", () => {
  const phone = (letter: string, over: Partial<PhoneInput> = {}) => ({
    secretHash: letter.repeat(43),
    address: `1.${letter.repeat(279)}`,
    label: `iPhone ${letter}`,
    ...over,
  });

  it("keeps one phone for a session and one for a secret, across a reload", async () => {
    const path = tmp();
    const store = createWebPushStore(createWebPushFilePersistence(path));
    const first = await store.savePhone("u-a", "s-1", phone("a"));
    expect(first.id).toBe(await pushDeviceId("a".repeat(43)));
    await store.savePhone("u-a", "s-2", phone("b"));
    // The app made a new secret; another member signed in on the same phone.
    await store.savePhone("u-a", "s-1", phone("c", { address: undefined }));
    await store.savePhone("u-b", "s-3", phone("b"));
    const again = createWebPushStore(createWebPushFilePersistence(path));
    const rows = (userId: string) =>
      again
        .phones(userId)
        .map(({ label, sessionIdHash, address }) => [
          label,
          sessionIdHash,
          address !== undefined,
        ]);
    expect(rows("u-a")).toEqual([["iPhone c", "s-1", false]]);
    expect(rows("u-b")).toEqual([["iPhone b", "s-3", true]]);
    expect(again.phoneOfSecret("a".repeat(43))).toBeNull();
    expect(again.phoneOfSecret("b".repeat(43))?.userId).toBe("u-b");
    expect(again.memberIds().sort()).toEqual(["u-a", "u-b"]);
    expect(again.ring("u-b")).not.toBeNull();

    const [{ id }] = again.phones("u-b");
    expect(again.remove("u-a", id)).toBe(false);
    expect(again.remove("u-b", id)).toBe(true);
    again.removeMember("u-a");
    const last = createWebPushStore(createWebPushFilePersistence(path));
    expect([last.memberIds(), last.phone(id)]).toEqual([[], null]);
  });

  it("does not lose the browsers for a phone's row that it cannot read", async () => {
    const path = tmp();
    const store = createWebPushStore(createWebPushFilePersistence(path));
    await store.upsert("u-a", device(1));
    await store.savePhone("u-a", "s-1", phone("a"));
    const file = JSON.parse(readFileSync(path, "utf8")) as {
      phones: unknown[];
    };
    for (const phones of ["none", [null, { id: 1 }, file.phones[0]]]) {
      writeFileSync(path, JSON.stringify({ ...file, phones }));
      const again = createWebPushStore(createWebPushFilePersistence(path));
      expect(again.list("u-a")).toHaveLength(1);
      expect(again.phones("u-a")).toHaveLength(Array.isArray(phones) ? 1 : 0);
    }
  });

  it("takes only a hash of a secret and a sealed address", () => {
    const good = phone("a");
    expect(parsePhoneInput({ secretHash: good.secretHash })).toEqual({
      ok: true,
      input: { secretHash: good.secretHash, label: "" },
    });
    expect(parsePhoneInput(good)).toEqual({ ok: true, input: good });
    for (const bad of [
      null,
      [],
      {},
      { ...good, secretHash: "a".repeat(42) },
      { ...good, secretHash: `${"a".repeat(42)}=` },
      { ...good, address: null },
      { ...good, address: "https://example.com" },
      { ...good, address: `${good.address}\n` },
      { ...good, address: `1.${"a".repeat(901)}` },
      { ...good, label: 1 },
    ])
      expect([bad, parsePhoneInput(bad).ok]).toEqual([bad, false]);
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
    ]) {
      expect([endpoint, parsePushDeviceInput(body({ endpoint })).ok]).toEqual([
        endpoint,
        true,
      ]);
    }
  });

  it("takes only an app or a browser as the kind, or none", () => {
    for (const kind of ["app", "browser"] as const) {
      const parsed = parsePushDeviceInput(body({ kind }));
      expect(parsed.ok && parsed.input.kind).toBe(kind);
    }
    expect(parsePushDeviceInput(body()).ok).toBe(true);
    for (const kind of ["phone", "", null, 1, ["app"]])
      expect([kind, parsePushDeviceInput(body({ kind })).ok]).toEqual([
        kind,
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
