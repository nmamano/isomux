import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { afterEach, expect, it } from "bun:test";
import { Apple, type Answer } from "./apple.ts";
import { fakeApple, type FakeAnswer, type FakeApple } from "./fake-apple.ts";

const MINUTE = 60_000;
const START = 1_798_700_000_000;
const KEY = generateKeyPairSync("ec", {
  namedCurve: "P-256",
}).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const PHONE = "ab".repeat(32);
const LATER = { is: "later", seconds: 60 } as const;

let fake: FakeApple | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

async function setUp({ pushTime = 2000, streams = 100 } = {}) {
  const its = (fake = await fakeApple(streams));
  const world = {
    fake: its,
    now: START,
    errors: [] as string[],
    apple: null as unknown as Apple,
    is: async () => (await world.apple.push(PHONE)).is,
  };
  world.apple = new Apple({
    origin: its.origin,
    topic: "com.example.app",
    keyId: "KEYKEYKEY1",
    teamId: "TEAMTEAM01",
    key: KEY,
    now: () => world.now,
    pushTime,
    onError: (reason) => world.errors.push(reason),
  });
  return world;
}

async function until(what: string, isSo: () => boolean | Promise<boolean>) {
  for (let n = 0; n < 200; n++) {
    if (await isSo()) return;
    await Bun.sleep(5);
  }
  throw new Error(`never: ${what}`);
}

const atOnce = <T>(answer: Promise<T>) =>
  Promise.race([answer, Bun.sleep(50).then(() => "not at once")]);

/** Answers each push when the test says so. */
function byHand(apple: FakeApple) {
  const waiting: ((answer: FakeAnswer) => void)[] = [];
  apple.answer = () => new Promise((done) => waiting.push(done));
  return {
    waiting,
    next: (answer: FakeAnswer = { status: 200 }) => waiting.shift()!(answer),
  };
}

it("sends Apple the same push for everyone, and nothing of who asked", async () => {
  const { apple, fake } = await setUp();
  expect(await apple.push(PHONE)).toEqual({ is: "taken" });
  const [{ headers, body }] = fake.pushes;
  const { authorization, ...rest } = headers;
  expect(Object.fromEntries(Object.entries(rest))).toEqual({
    ":method": "POST",
    ":path": `/3/device/${PHONE}`,
    ":scheme": "http",
    ":authority": new URL(fake.origin).host,
    "apns-topic": "com.example.app",
    "apns-push-type": "alert",
    "apns-priority": "10",
    // Apple keeps it for a day.
    "apns-expiration": String(START / 1000 + 86_400),
    "content-type": "application/json",
  });
  expect(authorization).toMatch(/^bearer /);
  // The installed apps know this text.
  expect(JSON.parse(body)).toEqual({
    aps: {
      alert: { "title-loc-key": "New message in Isomux" },
      "mutable-content": 1,
      sound: "default",
    },
  });
});

it("ends an address only when Apple says that the app is gone", async () => {
  const world = await setUp();
  const quarter = { is: "later", seconds: 900 } as const;
  const rows: [number, string | undefined, Answer, string][] = [
    [200, undefined, { is: "taken" }, "ok"],
    [410, "Unregistered", { is: "dead" }, "ok"],
    [410, "ExpiredToken", { is: "dead" }, "ok"],
    [410, undefined, quarter, "failing Status410"],
    [410, "SomethingNew", quarter, "failing SomethingNew"],
    [400, "BadDeviceToken", { is: "bad" }, "ok"],
    // About one address, and anybody can seal another app's: Apple's state stays.
    [400, "DeviceTokenNotForTopic", quarter, "ok"],
    [429, "TooManyRequests", quarter, "ok"],
    [400, "Unregistered", quarter, "failing Unregistered"],
    [403, "InvalidProviderToken", quarter, "key refused InvalidProviderToken"],
    [403, "BadDeviceToken", quarter, "key refused BadDeviceToken"],
    [
      429,
      "TooManyProviderTokenUpdates",
      { is: "later", seconds: 1200 },
      "failing TooManyProviderTokenUpdates",
    ],
    [500, "InternalServerError", quarter, "failing InternalServerError"],
    // It can go to the log, so only a word is taken.
    [503, `down for ${PHONE}`, quarter, "failing Status503"],
  ];
  for (const [status, reason, answer, state] of rows) {
    world.fake.answer = () => ({ status, reason });
    const before = world.errors.length;
    const name = `${status} ${reason}`;
    expect([name, await world.apple.push(PHONE)]).toEqual([name, answer]);
    const { is, reason: why } = world.apple.state;
    expect([name, [is, why].filter(Boolean).join(" ")]).toEqual([name, state]);
    expect([name, world.errors.slice(before)]).toEqual([
      name,
      answer.is === "later" ? [why ?? reason ?? ""] : [],
    ]);
  }
  // None of these is a fault of the connection.
  expect(world.fake.lines).toBe(1);
});

it("signs in once for 45 minutes, also over new connections", async () => {
  const world = await setUp();
  const signIn = async () => {
    expect(await world.is()).toBe("taken");
    return world.fake.pushes.at(-1)!.headers.authorization!;
  };
  const first = await signIn();
  const [head, claims, signature] = first.slice("bearer ".length).split(".");
  const read = (part: string) =>
    JSON.parse(Buffer.from(part, "base64url").toString()) as unknown;
  expect(read(head)).toEqual({ alg: "ES256", kid: "KEYKEYKEY1" });
  expect(read(claims)).toEqual({ iss: "TEAMTEAM01", iat: START / 1000 });
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: createPublicKey(KEY), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);

  world.now += 2 * MINUTE;
  world.fake.cut();
  await until("a new connection", async () => {
    await world.is();
    return world.fake.lines === 2;
  });
  world.now += 43 * MINUTE - 1;
  expect(await signIn()).toBe(first);
  world.now += 1;
  const second = await signIn();
  expect(second).not.toBe(first);
  expect(await signIn()).toBe(second);
});

// Apple refuses each push over its limit, and a new connection has a limit of one.
it("sends one push alone on a new connection, then as many as Apple allows", async () => {
  const { apple, fake } = await setUp({ streams: 4 });
  const hand = byHand(fake);
  const answers = Array.from({ length: 10 }, () => apple.push(PHONE));
  await until("the first push", () => hand.waiting.length === 1);
  await Bun.sleep(50);
  expect(fake.pushes).toHaveLength(1);
  hand.next();
  await until("four at once", () => hand.waiting.length === 4);
  await Bun.sleep(50);
  expect(fake.pushes).toHaveLength(5);
  for (let left = 9; left > 0; left--) {
    await until("the next push", () => hand.waiting.length > 0);
    hand.next();
  }
  expect(await Promise.all(answers)).toEqual(Array(10).fill({ is: "taken" }));
  expect([fake.most, fake.lines]).toEqual([4, 1]);
});

// So does Apple: only a good sign-in raises its limit.
it("goes on with one push at a time while Apple refuses the sign-in", async () => {
  const { apple, fake } = await setUp();
  const hand = byHand(fake);
  const answers = Array.from({ length: 4 }, () => apple.push(PHONE));
  for (let n = 1; n <= 3; n++) {
    await until("the next push", () => hand.waiting.length > 0);
    await Bun.sleep(20);
    expect([fake.pushes.length, hand.waiting.length]).toEqual([n, 1]);
    hand.next(
      n < 3 ? { status: 403, reason: "InvalidProviderToken" } : undefined,
    );
  }
  await until("the last push", () => hand.waiting.length > 0);
  hand.next();
  expect((await Promise.all(answers)).map(({ is }) => is)).toEqual([
    "later",
    "later",
    "taken",
    "taken",
  ]);
});

it("gives each push an answer when Apple cuts the connection, and none of them ends an address", async () => {
  const { apple, fake, errors } = await setUp();
  expect(await apple.push(PHONE)).toEqual({ is: "taken" });
  const hand = byHand(fake);
  const answers = Array.from({ length: 20 }, () => apple.push(PHONE));
  await until("all on their way", () => hand.waiting.length === 20);
  hand.next({ status: 410, reason: "Unregistered" });
  expect(await answers[0]).toEqual({ is: "dead" });
  fake.cut();
  expect(await Promise.all(answers.slice(1))).toEqual(Array(19).fill(LATER));
  expect(errors).toEqual([]);
});

it("lets the pushes on their way end when Apple asks for a new connection", async () => {
  const world = await setUp();
  expect(await world.is()).toBe("taken");
  world.now += 2 * MINUTE;
  const hand = byHand(world.fake);
  const old = [world.apple.push(PHONE), world.apple.push(PHONE)];
  await until("both on their way", () => hand.waiting.length === 2);
  world.fake.goAway();
  // The old connection was good, so the new one comes at once.
  const fresh: Promise<Answer>[] = [];
  await until("a new connection", () => {
    fresh.push(world.apple.push(PHONE));
    return world.fake.lines === 2;
  });
  while (
    hand.waiting.length > 0 ||
    world.fake.pushes.length < fresh.length + 3
  ) {
    if (hand.waiting.length > 0) hand.next();
    await Bun.sleep(5);
  }
  expect(await Promise.all([...old, ...fresh])).toEqual(
    Array(2 + fresh.length).fill({ is: "taken" }),
  );
});

it("waits longer after each connection that ends without an answer, up to 5 minutes", async () => {
  const world = await setUp({ pushTime: 300 });
  // The end of the connection, with no answer before it.
  world.fake.answer = () => {
    world.fake.cut();
    return "silent";
  };
  const breakOne = async () => {
    world.now += MINUTE + 1;
    world.fake.cut();
    world.fake.answer = () => {
      world.fake.cut();
      return "silent";
    };
    await until("the end of a new one", async () => {
      await world.is();
      return world.errors.length === 1;
    });
  };
  const waits = [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300];
  for (const [n, seconds] of waits.entries()) {
    expect(await world.apple.push(PHONE)).toEqual(LATER);
    await until("the end", () => world.errors.length === n + 1);
    expect(world.fake.lines).toBe(n + 1);
    // Too long to wait for: the answer comes at once, with no connection.
    world.now += seconds * 1000 - 301;
    expect(await atOnce(world.apple.push(PHONE))).toEqual(LATER);
    expect([seconds, world.fake.lines]).toEqual([seconds, n + 1]);
    world.now += 301;
  }
  expect(world.apple.state).toMatchObject({ is: "not reachable" });
  world.fake.answer = () => ({ status: 200 });
  expect(await world.is()).toBe("taken");
  expect(world.apple.state.is).toBe("ok");

  // It took our sign-in, but ended within a minute: 10 seconds at most, so that who
  // makes Apple end it again and again stops nobody else.
  world.now += MINUTE;
  world.fake.cut();
  await until("a refusal", async () => (await world.is()) === "later");
  world.now += 10_000 - 301;
  const { lines } = world.fake;
  expect(await world.is()).toBe("later");
  expect(world.fake.lines).toBe(lines);
  world.now += 301;
  expect(await world.is()).toBe("taken");

  // It was good for more than a minute: no wait, and the next failure starts at 1 s.
  world.now += MINUTE + 1;
  world.fake.cut();
  await until("a new connection", async () => {
    await world.is();
    return world.fake.lines === lines + 2;
  });
  world.errors.length = 0;
  await breakOne();
  world.now += 1000;
  world.fake.answer = () => ({ status: 200 });
  expect(await world.is()).toBe("taken");
});

it("gives up a connection that says nothing, and says later", async () => {
  const world = await setUp({ pushTime: 150 });
  expect(await world.is()).toBe("taken");
  world.fake.answer = () => "silent";
  // One push, as in a quiet night: no other one shows that the connection is dead.
  expect(await world.apple.push(PHONE)).toEqual(LATER);
  await until("the end", () => world.errors.length > 0);
  expect(world.apple.state).toMatchObject({
    is: "not reachable",
    reason: "NoAnswer",
  });
  world.fake.answer = () => ({ status: 200 });
  world.now += 1000;
  expect(await world.is()).toBe("taken");
  expect(world.fake.lines).toBe(2);
});

// After a break the oldest push in the queue has little of its time left. Its end says
// nothing about the new connection, which the others need.
it("keeps a new connection when a push ends that waited long before it", async () => {
  const world = await setUp({ pushTime: 1000 });
  world.fake.answer = () => {
    world.fake.cut();
    return "silent";
  };
  expect(await world.is()).toBe("later");
  await until("the end", () => world.errors.length === 1);
  const hand = byHand(world.fake);
  world.now += 100;
  const old = world.apple.push(PHONE);
  await Bun.sleep(700);
  world.now += 900;
  const others = [1, 2, 3].map(() => world.apple.push(PHONE));
  await until("the old one is on its way", () => hand.waiting.length === 1);
  // Apple had it for a third of the time at most.
  expect(await old).toEqual(LATER);
  for (let n = 0; n < 4; n++) {
    await until("the next push", () => hand.waiting.length > 0);
    hand.next();
  }
  expect(await Promise.all(others)).toEqual(Array(3).fill({ is: "taken" }));
  expect([world.fake.lines, world.errors.length]).toEqual([2, 1]);
});

// With offices that ask all the time, each push gets its turn only when the one before it
// ends, so none of them has much time on the connection.
it("gives up a new connection that says nothing, also when each push waited long", async () => {
  const world = await setUp({ pushTime: 400 });
  world.fake.answer = () => {
    world.fake.cut();
    return "silent";
  };
  expect(await world.is()).toBe("later");
  await until("the end", () => world.errors.length === 1);
  world.fake.answer = () => "silent";
  world.now += 700;
  const answers: Promise<Answer>[] = [];
  for (let n = 0; n < 80 && !world.errors.includes("NoAnswer"); n++) {
    if (n === 17) world.now += 300;
    answers.push(world.apple.push(PHONE));
    await Bun.sleep(20);
  }
  expect(world.fake.lines).toBe(2);
  expect(world.errors).toContain("NoAnswer");
  await world.apple.close();
  expect(new Set((await Promise.all(answers)).map(({ is }) => is))).toEqual(
    new Set(["later"]),
  );
});

it("ends with the answers of the pushes on their way, and takes no new one", async () => {
  const { apple, fake } = await setUp();
  const hand = byHand(fake);
  const [sent, queued] = [apple.push(PHONE), apple.push(PHONE)];
  await until("one on its way", () => hand.waiting.length === 1);
  let isClosed = false;
  const closed = apple.close().then(() => (isClosed = true));
  expect(await queued).toEqual(LATER);
  expect(await apple.push(PHONE)).toEqual(LATER);
  expect(isClosed).toBe(false);
  hand.next({ status: 410, reason: "Unregistered" });
  expect(await sent).toEqual({ is: "dead" });
  await closed;
  expect(fake.pushes).toHaveLength(1);
});
