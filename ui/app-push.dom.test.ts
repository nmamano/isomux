// Notifications in our phone app, the page's side (task 49e075ad): what it
// makes of the app's registration and the member's list of devices. The button:
// components/PushDevicesBlock.dom.test.tsx; the messages themselves:
// app-channel.dom.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { ANA, BO, OFFICE_KEY, appPush, idOf } =
  await import("./test-support/app-push.ts");
const { openAppChannel } = await import("./app-channel.ts");
const { keepAppPush, lookAtAppPush, turnOnAppPush } =
  await import("./app-push.ts");
const { FORGET_DEVICE_TIMEOUT_MS, forgetThisDevice } =
  await import("./push-subscription.ts");
const { setApiShim } = await import("./api.ts");
const { runTestFileResets } = await import("./test-file-resets.ts");

type AppPush = ReturnType<typeof appPush>;
let phone: AppPush["phone"];
let office: AppPush["office"];
let shell: AppPush["shell"];
function start() {
  runTestFileResets();
  localStorage.clear();
  ({ phone, office, shell } = appPush());
  openAppChannel();
}
beforeEach(start);
afterEach(() => {
  jest.useRealTimers();
  localStorage.clear();
  delete window.isomuxApp;
});
afterAll(() => setApiShim(null));

const settled = () => new Promise((done) => setTimeout(done, 5));
const sayHello = () =>
  shell.say({ type: "hello", phone: "android", takes: ["notifications"] });
const list = ({ username } = ANA) => ({
  publicKey: office.key,
  devices: office.lists[username],
});
const writes = () => office.calls.filter((call) => call !== "GET");
const lookId = async (member = ANA) => (await lookAtAppPush(member)).id;

/** Ana's phone is on, and the page has seen it. */
async function isOn(address: string) {
  phone.address = address;
  await office.has(address);
  expect(await lookId()).toBe(await idOf(address));
  phone.wants.length = office.calls.length = 0;
}

async function heldBack(call: string) {
  let go!: () => void;
  office.slow = { call, until: new Promise<void>((done) => (go = done)) };
  return go;
}

describe("a new address of the phone", () => {
  it("takes the place of the old one with no press, at the load and while the page stays open", async () => {
    phone.address = "a";
    await office.has("a");
    await office.has("laptop");
    const stop = keepAppPush(ANA);
    await settled();
    expect([phone.wants, writes()]).toEqual([["state"], []]);
    for (const address of ["b", "c"]) {
      phone.address = address;
      sayHello();
      await settled();
      expect(office.ids().sort()).toEqual(
        [await idOf(address), await idOf("laptop")].sort(),
      );
    }
    // Google refused the old one, so the office dropped it: the usual case.
    office.lists.ana = [];
    phone.address = "d";
    sayHello();
    await settled();
    expect(office.ids()).toEqual([await idOf("d")]);
    expect(phone.address).toBe("d");
    // The page has nothing more to do.
    office.calls.length = 0;
    sayHello();
    await settled();
    expect(office.calls).toEqual(["GET"]);
    stop();
    office.calls.length = 0;
    sayHello();
    await settled();
    expect(office.calls).toEqual([]);
  });

  it("goes in the next time when the office did not answer", async () => {
    await isOn("a");
    phone.address = "b";
    office.down = "POST";
    expect(await lookId()).toBeNull();
    expect(phone.address).toBe("b");
    office.down = null;
    expect(await lookId()).toBe(await idOf("b"));
    expect(office.ids()).toEqual([await idOf("b")]);
  });

  // With both in the list, each message can ring twice.
  it("takes the old one out the next time when that failed", async () => {
    await isOn("a");
    phone.address = "b";
    office.down = "DELETE";
    for (let i = 0; i < 2; i++) {
      expect(await lookId()).toBe(await idOf("b"));
      expect(office.ids()).toEqual([await idOf("a"), await idOf("b")]);
    }
    office.down = null;
    await lookId();
    expect(office.ids()).toEqual([await idOf("b")]);
  });

  it("goes in for the same member under another name, and not for another member under the same", async () => {
    await isOn("a");
    office.lists.anna = office.lists.ana;
    phone.address = "b";
    expect(await lookId({ ...ANA, username: "anna" })).toBe(await idOf("b"));
    phone.address = "c";
    expect(await lookId({ ...BO, username: "anna" })).toBeNull();
    expect(office.ids("anna")).toEqual([await idOf("b")]);
  });
});

// Task 04db1d0c: the list tells our app from a browser. An entry from before
// that does not say it, and the app's page is the one that knows.
describe("an entry of this phone that does not say what it is", () => {
  it("is saved once more as the app's, with no press, and then left alone", async () => {
    phone.address = "a";
    await office.has("a");
    await office.has("laptop");
    for (const device of office.lists.ana) delete device.kind;
    expect(await lookId()).toBe(await idOf("a"));
    expect(writes()).toEqual(["POST"]);
    expect(office.saved[0]?.kind).toBe("app");
    // The laptop's entry is not this page's to change.
    expect(office.lists.ana.map(({ kind }) => kind).sort()).toEqual([
      "app",
      undefined,
    ] as never);
    await lookId();
    expect(writes()).toEqual(["POST"]);
  });

  it("stays on when that save fails, and the next look tries again", async () => {
    phone.address = "a";
    await office.has("a");
    delete office.lists.ana[0].kind;
    office.down = "POST";
    expect(await lookId()).toBe(await idOf("a"));
    office.down = null;
    expect(await lookId()).toBe(await idOf("a"));
    expect(office.lists.ana).toMatchObject([{ kind: "app" }]);
  });
});

describe("a phone that is in no list of the member", () => {
  // The office's answer to the save got lost, or the page closed before it.
  it("shows as on when the office has it, and its next address goes in by itself", async () => {
    office.down = "POST";
    await turnOnAppPush(ANA, list()).catch(() => {});
    office.down = null;
    await office.has("first-1");
    expect(await lookId()).toBe(await idOf("first-1"));
    phone.address = "b";
    expect(await lookId()).toBe(await idOf("b"));
  });

  // Else the phone goes on showing the messages of the member before, and a
  // dead address comes back at each press.
  it("ends in the app, whatever the reason, and the next press has a new address", async () => {
    const reasons: [string, () => unknown, typeof ANA][] = [
      ["never in the office", () => localStorage.clear(), ANA],
      ["removed, or dead", () => {}, ANA],
      ["another member now", () => office.has("a"), BO],
      ["another member, new address", () => (phone.address = "b"), BO],
    ];
    for (const [why, happens, member] of reasons) {
      start();
      await isOn("a");
      office.lists.ana = [];
      await happens();
      const before = office.ids();
      const seen = { why, id: await lookId(member), wants: phone.wants };
      expect(seen).toEqual({ why, id: null, wants: ["state", "off"] });
      expect([writes(), office.ids()]).toEqual([[], before]);
      expect(await turnOnAppPush(member, list(member))).toBe("on");
      expect(office.ids(member.username)).toEqual([await idOf("first-1")]);
      expect(phone.asked).toBe(1);
      // The page forgot who had the phone before.
      phone.address = "z";
      expect(await lookId(member)).toBe(await idOf("z"));
    }
  });

  // Only a list that came says that the phone is in none. With another key the
  // app deletes the registration.
  it("stays in the app when the office has no key, or its list did not load", async () => {
    phone.address = "a";
    office.key = "";
    expect(await lookId()).toBeNull();
    office.key = OFFICE_KEY;
    office.down = "GET";
    expect(await lookId().catch(() => "no list")).toBe("no list");
    expect([phone.wants, phone.address]).toEqual([[], "a"]);
  });
});

it("a phone whose settings block notifications shows that, and is on again after them", async () => {
  await isOn("a");
  phone.person = "denied";
  expect(await lookAtAppPush(ANA)).toMatchObject({ id: null, blocked: true });
  phone.person = "yes";
  expect(await lookAtAppPush(ANA)).toMatchObject({
    id: await idOf("a"),
    blocked: false,
  });
});

describe("a press", () => {
  it("saves the phone for this member", async () => {
    expect(await turnOnAppPush(ANA, list())).toBe("on");
    expect(office.saved).toMatchObject([{ label: "Phone" }]);
    expect(office.ids()).toEqual([await idOf("first-1")]);
    expect(office.ids("bo")).toEqual([]);
  });

  // The app lost its registration, for example with another key of the office.
  it("takes out the address that this phone had before, and no other device", async () => {
    await isOn("a");
    await office.has("laptop");
    phone.address = null;
    expect(await lookId()).toBeNull();
    expect(await turnOnAppPush(ANA, list())).toBe("on");
    expect(office.ids()).toEqual([await idOf("laptop"), await idOf("first-1")]);
  });

  it("saves nothing without an address, and says why there is none", async () => {
    for (const [person, reason, result] of [
      ["no", undefined, "dismissed"],
      ["denied", undefined, "blocked"],
      ["failed", "no-google", "no-google"],
      ["failed", "no-answer", "no-answer"],
      ["failed", "refused", "refused"],
      // Of a later version of the app.
      ["failed", "later", "no-answer"],
    ] as const) {
      Object.assign(phone, { person, reason });
      expect(await turnOnAppPush(ANA, list())).toBe(result);
    }
    expect(office.calls).toEqual([]);
  });
});

it("asks one question at a time, and looks once more for all that came during a look", async () => {
  const go = await heldBack("GET");
  const stop = keepAppPush(ANA);
  await settled();
  const press = turnOnAppPush(ANA, list());
  sayHello();
  sayHello();
  const looked = lookAtAppPush(ANA);
  go();
  expect(await press).toBe("on");
  expect((await looked).id).toBe(await idOf("first-1"));
  await settled();
  // No "off": the look after the press finds the phone in the list.
  expect(phone.wants).toEqual(["state", "on", "state"]);
  expect([phone.mostOpen, office.calls]).toEqual([1, ["GET", "POST", "GET"]]);
  stop();
});

it("a look without an answer ends and changes nothing, and the next one has its own", async () => {
  jest.useFakeTimers();
  phone.address = "a";
  await office.has("a");
  phone.answers = false;
  let end: string | null | undefined;
  void lookId().then((id) => (end = id));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(phone.wants).toEqual(["state"]);
  expect(end).toBeUndefined();
  jest.advanceTimersByTime(60_000);
  phone.answers = true;
  expect(await lookId()).toBe(await idOf("a"));
  expect(end).toBeNull();
});

describe("a sign-out", () => {
  it("takes the phone out of the list, with a new address the old one too, and then tells the app", async () => {
    await isOn("a");
    await office.has("laptop");
    phone.address = "b";
    const go = await heldBack("DELETE");
    const out = forgetThisDevice(ANA);
    await settled();
    expect(writes().sort()).toEqual(
      [`DELETE ${await idOf("a")}`, `DELETE ${await idOf("b")}`].sort(),
    );
    expect(phone.address).toBe("b");
    go();
    await out;
    expect(office.ids()).toEqual([await idOf("laptop")]);
    expect(phone.address).toBeNull();
    // The next sign-in on this phone starts with no phone.
    phone.address = "c";
    expect(await lookId()).toBeNull();
    expect(office.saved).toEqual([]);
  });

  it("leaves nothing of the phone in the list, also when a swap or a press is on its way there", async () => {
    for (const work of [
      () => lookAtAppPush(ANA),
      () => turnOnAppPush(ANA, list()),
    ]) {
      start();
      await isOn("a");
      phone.address = "b";
      const go = await heldBack("POST");
      const working = work();
      await settled();
      expect(writes()).toEqual(["POST"]);
      const out = forgetThisDevice(ANA);
      await settled();
      go();
      await Promise.all([working, out]);
      expect(office.ids()).toEqual([]);
      expect(phone.address).toBeNull();
    }
  });

  it("lets a look that has not asked the app yet end there", async () => {
    await isOn("a");
    phone.address = "b";
    const go = await heldBack("GET");
    const look = lookAtAppPush(ANA);
    await settled();
    const out = forgetThisDevice(ANA);
    go();
    await Promise.all([look, out]);
    expect(phone.wants).toEqual(["state", "off"]);
    expect(office.saved).toEqual([]);
  });

  it("ends a press that still waits for the person, and saves nothing after it", async () => {
    phone.answers = false;
    const press = turnOnAppPush(ANA, list());
    await settled();
    phone.answers = true;
    await forgetThisDevice(ANA);
    // The person says yes now.
    shell.say({
      type: "notifications",
      want: "on",
      state: "on",
      device: {
        endpoint: "https://fcm.googleapis.com/fcm/send/late",
        keys: {},
      },
    });
    expect(await press).toBe("dismissed");
    expect(office.saved).toEqual([]);
    expect(phone.wants).toEqual(["on", "state", "off"]);
  });

  it("tells the app in 3 seconds, also when neither the app nor the office answers", async () => {
    for (const silent of ["app", "office"]) {
      jest.useFakeTimers();
      start();
      phone.address = "a";
      await office.has("a");
      if (silent === "app") phone.answers = false;
      else office.slow = { call: "GET", until: new Promise(() => {}) };
      const ends: string[] = [];
      const now = () => ({ silent, ends, address: phone.address });
      void forgetThisDevice(ANA).then(() => ends.push(silent));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(now()).toEqual({ silent, ends: [], address: "a" });
      jest.advanceTimersByTime(FORGET_DEVICE_TIMEOUT_MS);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(now()).toEqual({ silent, ends: [silent], address: null });
      jest.useRealTimers();
    }
  });
});
