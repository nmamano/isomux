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

const { MEMBER, OFFICE_KEY, appPush, idOf } =
  await import("./test-support/app-push.ts");
const { openAppChannel, tellBadge } = await import("./app-channel.ts");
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
beforeEach(() => {
  runTestFileResets();
  ({ phone, office, shell } = appPush());
  openAppChannel();
});
afterEach(() => {
  jest.useRealTimers();
  delete window.isomuxApp;
});
afterAll(() => setApiShim(null));

const settled = () => new Promise((done) => setTimeout(done, 5));
const sayHello = () =>
  shell.say({
    type: "hello",
    phone: "android",
    takes: ["notifications", "badge"],
  });
const list = () => ({ publicKey: office.key, devices: office.devices });
const writes = () => office.calls.filter((call) => call !== "GET");

async function heldBack(call: string) {
  let go!: () => void;
  office.slow = { call, until: new Promise<void>((done) => (go = done)) };
  return go;
}

describe("a new address of the phone", () => {
  it("takes the place of the old one with no press, at the load and while the page stays open", async () => {
    phone.address = "a";
    await office.has("a");
    const stop = keepAppPush(MEMBER);
    await settled();
    expect([phone.wants, writes()]).toEqual([["state"], []]);
    // Apple said that the old one is dead.
    office.devices[0].ended = true;
    for (const address of ["b", "c"]) {
      await phone.renew(address);
      sayHello();
      await settled();
      expect(office.ids()).toEqual([await idOf(address)]);
      expect(phone.save).toBe(false);
    }
    expect(office.saved.map(({ asked }) => asked)).toEqual([
      undefined,
      undefined,
    ]);
    stop();
    office.calls.length = 0;
    sayHello();
    await settled();
    expect(office.calls).toEqual([]);
  });

  it("goes in the next time when the office did not answer, and is no swap to a member who removed the phone", async () => {
    phone.address = "a";
    await office.has("a");
    await phone.renew("b");
    office.down = "POST";
    expect((await lookAtAppPush(MEMBER)).id).toBeNull();
    expect(phone.save).toBe(true);
    office.down = null;
    const now = await lookAtAppPush(MEMBER);
    expect([now.id, now.data.devices.map(({ id }) => id)]).toEqual([
      await idOf("b"),
      [await idOf("b")],
    ]);
    expect(phone.save).toBe(false);

    await phone.renew("c");
    office.devices = [];
    expect((await lookAtAppPush(MEMBER)).id).toBeNull();
    expect([office.ids(), phone.save]).toEqual([[], true]);
  });

  // The app answered, the page saved, and the page closed before "saved".
  it("is confirmed with no second swap when the office has it already", async () => {
    phone.address = "a";
    await phone.renew("b");
    await office.has("b");
    expect((await lookAtAppPush(MEMBER)).id).toBe(await idOf("b"));
    expect([writes(), phone.save]).toEqual([[], false]);
  });
});

describe("a phone that shows as Off", () => {
  it("sends the office nothing and confirms nothing, whatever the reason", async () => {
    phone.address = "a";
    const looks = async () => {
      const { id, blocked } = await lookAtAppPush(MEMBER);
      return { id, blocked, writes: writes(), wants: phone.wants.splice(0) };
    };
    const off: Awaited<ReturnType<typeof looks>> = {
      id: null,
      blocked: false,
      writes: [],
      wants: ["state"],
    };
    // The member removed it, or another member is signed in now.
    expect(await looks()).toEqual(off);
    // The first try did not reach the office.
    phone.save = true;
    expect(await looks()).toEqual(off);
    // Its address is dead.
    await office.has("a", { ended: true });
    expect(await looks()).toEqual(off);
    phone.save = false;
    expect(await looks()).toEqual(off);
    // The person refused in the phone's settings.
    delete office.devices[0].ended;
    phone.person = "denied";
    expect(await looks()).toEqual({ ...off, blocked: true });
    phone.person = "yes";
    expect((await looks()).id).toBe(await idOf("a"));
  });

  // With another key the app deletes the registration.
  it("asks the app nothing when the office has no key, or its list did not load", async () => {
    phone.address = "a";
    office.key = "";
    expect((await lookAtAppPush(MEMBER)).id).toBeNull();
    office.key = OFFICE_KEY;
    office.down = "GET";
    expect(await lookAtAppPush(MEMBER).catch(() => "no list")).toBe("no list");
    expect([phone.wants, phone.address]).toEqual([[], "a"]);
  });
});

describe("a press", () => {
  it("saves the phone for this member, tells the app, and sends the badge that 'off' had cleared", async () => {
    tellBadge(3);
    shell.messages.length = 0;
    expect(await turnOnAppPush(MEMBER, list())).toBe("on");
    expect(office.saved).toMatchObject([{ asked: true, label: "Phone" }]);
    expect(office.ids()).toEqual([await idOf("first-1")]);
    expect(shell.messages).toEqual([
      { type: "notifications", want: "on", key: OFFICE_KEY },
      { type: "badge", count: 3 },
      { type: "notifications", want: "saved", key: OFFICE_KEY },
    ]);
  });

  it("gets a new address for a dead one, with one question to the person", async () => {
    phone.address = "dead";
    await office.has("dead", { ended: true });
    expect(await turnOnAppPush(MEMBER, list())).toBe("on");
    expect(phone.wants).toEqual(["on", "off", "on", "saved"]);
    expect(phone.asked).toBe(1);
    expect(office.ids()).toContain(await idOf("first-1"));
  });

  it("takes the old address out for a new one that the office refused by itself", async () => {
    phone.address = "a";
    await office.has("other");
    await phone.renew("b");
    phone.replaces = await idOf("other");
    expect(await turnOnAppPush(MEMBER, list())).toBe("on");
    expect(office.ids()).toEqual([await idOf("b")]);
  });

  it("saves nothing without the person's yes, and confirms nothing that the office did not take", async () => {
    for (const [person, result] of [
      ["no", "dismissed"],
      ["denied", "blocked"],
      ["failed", "failed"],
    ] as const) {
      phone.person = person;
      expect(await turnOnAppPush(MEMBER, list())).toBe(result);
    }
    expect(office.calls).toEqual([]);
    phone.person = "yes";
    office.down = "POST";
    expect(await turnOnAppPush(MEMBER, list()).catch(() => "down")).toBe(
      "down",
    );
    expect(phone.wants).not.toContain("saved");
  });
});

it("asks one question at a time, and looks once more for all that came during a look", async () => {
  phone.address = "a";
  await office.has("a");
  const go = await heldBack("GET");
  const stop = keepAppPush(MEMBER);
  await settled();
  const press = turnOnAppPush(MEMBER, list());
  sayHello();
  sayHello();
  const looked = lookAtAppPush(MEMBER);
  go();
  expect(await press).toBe("on");
  expect((await looked).id).toBe(await idOf("a"));
  await settled();
  expect(phone.wants).toEqual(["state", "on", "saved", "state"]);
  expect([phone.mostOpen, office.calls]).toEqual([1, ["GET", "POST", "GET"]]);
  stop();
});

it("a look without an answer ends, and the next one has its own", async () => {
  jest.useFakeTimers();
  phone.address = "a";
  await office.has("a");
  phone.answers = false;
  let end: string | null | undefined;
  void lookAtAppPush(MEMBER).then(({ id }) => (end = id));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(phone.wants).toEqual(["state"]);
  expect(end).toBeUndefined();
  jest.advanceTimersByTime(60_000);
  phone.answers = true;
  expect((await lookAtAppPush(MEMBER)).id).toBe(await idOf("a"));
  expect(end).toBeNull();
});

describe("a sign-out", () => {
  it("takes the phone out of the list, with a new address the old one too, and then tells the app", async () => {
    phone.address = "a";
    await office.has("a");
    await office.has("laptop");
    await phone.renew("b");
    const go = await heldBack("DELETE");
    const out = forgetThisDevice(MEMBER);
    await settled();
    expect(writes().sort()).toEqual(
      [`DELETE ${await idOf("a")}`, `DELETE ${await idOf("b")}`].sort(),
    );
    expect(phone.address).toBe("b");
    go();
    await out;
    expect(office.ids()).toEqual([await idOf("laptop")]);
    expect(phone.address).toBeNull();
  });

  it("leaves nothing of the phone in the list, also when a swap or a press is on its way there", async () => {
    for (const work of [
      () => lookAtAppPush(MEMBER),
      () => turnOnAppPush(MEMBER, list()),
    ]) {
      phone.address = "a";
      office.devices = [];
      await office.has("a");
      await phone.renew("b");
      const go = await heldBack("POST");
      phone.wants.length = office.calls.length = 0;
      const working = work();
      await settled();
      expect(writes()).toEqual(["POST"]);
      const out = forgetThisDevice(MEMBER);
      await settled();
      go();
      await Promise.all([working, out]);
      expect(office.ids()).toEqual([]);
      expect(phone.address).toBeNull();
      expect(phone.wants).not.toContain("saved");
    }
  });

  it("lets a look that has not asked the app yet end there", async () => {
    phone.address = "a";
    await office.has("a");
    await phone.renew("b");
    const go = await heldBack("GET");
    const look = lookAtAppPush(MEMBER);
    await settled();
    const out = forgetThisDevice(MEMBER);
    go();
    await Promise.all([look, out]);
    expect(phone.wants).toEqual(["state", "off"]);
    expect(office.saved).toEqual([]);
  });

  it("ends a press that still waits for the person, and saves nothing after it", async () => {
    phone.answers = false;
    const press = turnOnAppPush(MEMBER, list());
    await settled();
    phone.answers = true;
    phone.address = null;
    await forgetThisDevice(MEMBER);
    // The person says yes now.
    shell.say({
      type: "notifications",
      want: "on",
      state: "on",
      device: { endpoint: "https://push.isomux.com/late", keys: {} },
    });
    expect(await press).toBe("dismissed");
    expect(office.saved).toEqual([]);
    expect(phone.wants).toEqual(["on", "state", "off"]);
  });

  it("tells the app in 3 seconds, also when neither the app nor the office answers", async () => {
    for (const silent of ["app", "office"]) {
      jest.useFakeTimers();
      runTestFileResets();
      ({ phone, office, shell } = appPush());
      openAppChannel();
      phone.address = "a";
      await office.has("a");
      if (silent === "app") phone.answers = false;
      else office.slow = { call: "GET", until: new Promise(() => {}) };
      const ends: string[] = [];
      const now = () => ({ silent, ends, address: phone.address });
      void forgetThisDevice(MEMBER).then(() => ends.push(silent));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(now()).toEqual({
        silent,
        ends: [],
        address: "a",
      });
      jest.advanceTimersByTime(FORGET_DEVICE_TIMEOUT_MS);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(now()).toEqual({
        silent,
        ends: [silent],
        address: null,
      });
      jest.useRealTimers();
    }
  });
});
