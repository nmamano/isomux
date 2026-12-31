import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "bun:test";
import { addressKey } from "./address.ts";
import type { Answer } from "./apple.ts";
import { Bucket, networkOf } from "./limits.ts";
import { sealAddress } from "./seal.ts";
import { Wake } from "./wake.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TODAY = 20_818;
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const publicKey = pair.publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-65);

const PHONE = "ab".repeat(32);
const address = (lastDay = TODAY + 35) =>
  sealAddress(publicKey, "1", { phone: PHONE, lastDay });

function setUp(placeTime?: number) {
  const wake: Wake = new Wake({
    keys: new Map([["1", addressKey(pem)]]),
    push: (phone) => {
      office.asked.push(phone);
      return office.isHeld
        ? new Promise((done) => office.held.push(done))
        : Promise.resolve(office.answer);
    },
    placeTime,
    now: () => office.now,
    onError: (reason) => office.errors.push(reason),
  });
  const office = {
    wake,
    now: TODAY * DAY,
    answer: { is: "taken" } as Answer,
    /** The phones that Apple was asked for. */
    asked: [] as string[],
    errors: [] as string[],
    /** Apple answers when the test says so. */
    isHeld: false,
    held: [] as ((answer: Answer) => void)[],
    /** "<status> <our header> <Retry-After>" */
    async post(
      body: string,
      from: string | null = "192.0.2.1",
      path = "/v1/wake",
    ) {
      const res = await wake.fetch(
        new Request(`http://wake${path}`, {
          method: "POST",
          body,
          headers: from === null ? {} : { "x-forwarded-for": from },
        }),
      );
      expect(await res.text()).toBe("");
      const { status, headers } = res;
      return [status, headers.get("isomux-wake"), headers.get("retry-after")]
        .filter((part) => part !== null)
        .join(" ");
    },
  };
  return office;
}

// README.md, "The contract": old offices live by it for years.
it("gives the office the answer of the contract for each answer of Apple", async () => {
  const office = setUp();
  for (const [answer, says] of [
    [{ is: "taken" }, "202 taken"],
    [{ is: "dead" }, "410 dead"],
    [{ is: "bad" }, "400 bad"],
    [{ is: "later", seconds: 900 }, "503 later 900"],
  ] as const) {
    office.answer = answer;
    expect([answer.is, await office.post(address())]).toEqual([
      answer.is,
      says,
    ]);
  }
  expect(office.asked).toEqual(Array(4).fill(PHONE));
  expect(office.wake.totals).toEqual({
    taken: 1,
    limited: 0,
    dead: 1,
    bad: 1,
    errors: 1,
  });

  // Not this route: no header, so an office takes it as "later".
  expect(await office.post(address(), "192.0.2.1", "/")).toBe("404");
  expect(await office.post(address(), "192.0.2.1", "/v1/wake/")).toBe("404");
  const get = await office.wake.fetch(new Request("http://wake/v1/wake"));
  expect([get.status, get.headers.get("isomux-wake")]).toEqual([404, null]);
  expect(office.asked).toHaveLength(4);
});

it("asks Apple only for an address of ours that is not over", async () => {
  const office = setUp();
  office.now += DAY - 1;
  for (const [lastDay, says] of [
    [TODAY - 1, "400 bad"],
    [TODAY, "202 taken"],
    [TODAY + 36, "202 taken"],
    [TODAY + 37, "400 bad"],
  ] as const)
    expect([lastDay, await office.post(address(lastDay))]).toEqual([
      lastDay,
      says,
    ]);
  for (const body of ["", "{}", address() + "x".repeat(1024)])
    expect(await office.post(body)).toBe("400 bad");
  expect(office.asked).toHaveLength(2);
});

it("wakes one address 3 times at once, then once every 2 minutes, whoever asks", async () => {
  const office = setUp();
  const one = address();
  let network = 0;
  const post = (body: string) => office.post(body, `198.51.100.${++network}`);
  for (let n = 0; n < 3; n++) expect(await post(one)).toBe("202 taken");
  expect(await post(one)).toBe("429 later 120");
  // The same phone in another office has its own limit.
  expect(await post(address())).toBe("202 taken");
  office.now += 2 * MINUTE - 1;
  expect(await post(one)).toBe("429 later 1");
  office.now += 1;
  expect(await post(one)).toBe("202 taken");
  expect(await post(one)).toBe("429 later 120");
  // A refusal costs nothing: after 6 quiet minutes it is full again, and no fuller.
  office.now += 6 * MINUTE;
  for (let n = 0; n < 3; n++) expect(await post(one)).toBe("202 taken");
  expect(await post(one)).toBe("429 later 120");
  expect(office.asked).toHaveLength(8);
});

it("takes 60 requests at once from one server, then one a second", async () => {
  const office = setUp();
  // The proxy writes at the end; what stands before it, the sender made up.
  const post = (n: number) => office.post("x", `203.0.113.${n}, 192.0.2.7`);
  for (let n = 0; n < 60; n++) expect(await post(n)).toBe("400 bad");
  expect(await post(60)).toBe("429 later 1");
  expect(await office.post("x", "192.0.2.8")).toBe("400 bad");
  office.now += 1000;
  expect(await post(61)).toBe("400 bad");
  expect(await post(62)).toBe("429 later 1");
});

it("closes for a server after 5 addresses that Apple does not know, until 10 minutes are over", async () => {
  const office = setUp();
  // None of these is a sign of guessing.
  for (const answer of [
    { is: "dead" },
    { is: "taken" },
    { is: "later", seconds: 60 },
  ] as const) {
    office.answer = answer;
    for (let n = 0; n < 5; n++) await office.post(address());
  }
  for (let n = 0; n < 5; n++) await office.post("no address");
  office.answer = { is: "bad" };
  for (let n = 0; n < 5; n++) {
    expect(await office.post(address())).toBe("400 bad");
    office.now += MINUTE;
  }
  office.answer = { is: "taken" };
  const asked = office.asked.length;
  expect(await office.post(address())).toBe("429 later 300");
  expect(office.asked).toHaveLength(asked);
  expect(await office.post(address(), "192.0.2.2")).toBe("202 taken");
  office.now += 5 * MINUTE - 1;
  expect(await office.post(address())).toBe("429 later 1");
  office.now += 1;
  expect(await office.post(address())).toBe("202 taken");
});

// A strike counts only when Apple has answered.
it("asks Apple for 5 bad addresses at most, also when all come at once", async () => {
  const office = setUp();
  office.isHeld = true;
  const answers = Array.from({ length: 60 }, () => office.post(address()));
  const other = office.post(address(), "192.0.2.2");
  await Bun.sleep(20);
  // Another server has places of its own.
  expect(office.asked).toHaveLength(6);
  office.held.splice(5, 1)[0]({ is: "taken" });
  expect(await other).toBe("202 taken");

  // A good one gives its place to the next, a bad one takes it away.
  office.held.shift()!({ is: "taken" });
  await Bun.sleep(5);
  expect([office.held.length, office.asked.length]).toEqual([5, 7]);
  for (let left = 4; left > 0; left--) {
    office.held.shift()!({ is: "bad" });
    await Bun.sleep(5);
    expect([left, office.held.length]).toEqual([left, left]);
  }
  // One strike is left, so one place: also after an answer that is no strike.
  office.held.shift()!({ is: "dead" });
  await Bun.sleep(5);
  expect([office.held.length, office.asked.length]).toEqual([1, 8]);
  office.held.shift()!({ is: "bad" });
  const says = await Promise.all(answers);
  const count = (text: string) => says.filter((one) => one === text).length;
  expect([
    count("202 taken"),
    count("410 dead"),
    count("400 bad"),
    count("429 later 600"),
  ]).toEqual([1, 1, 5, 53]);
  expect([office.asked.length, office.held.length]).toEqual([8, 0]);
});

it("wakes 60 phones of one server at once, 5 at a time, and lets none wait for ever", async () => {
  const office = setUp(100);
  office.isHeld = true;
  const answers = Array.from({ length: 60 }, () => office.post(address()));
  await Bun.sleep(5);
  while (office.held.length > 0) {
    expect(office.held.length).toBeLessThanOrEqual(5);
    for (const answer of office.held.splice(0)) answer({ is: "taken" });
    await Bun.sleep(1);
  }
  expect(await Promise.all(answers)).toEqual(Array(60).fill("202 taken"));

  // Apple is silent: who has no place gets an answer, and the places come back.
  office.now += MINUTE;
  const stuck = Array.from({ length: 5 }, () => office.post(address()));
  await Bun.sleep(5);
  const waiting = Array.from({ length: 6 }, () => office.post(address()));
  expect(await Promise.all(waiting)).toEqual(Array(6).fill("429 later 60"));
  for (const answer of office.held.splice(0))
    answer({ is: "later", seconds: 60 });
  expect(await Promise.all(stuck)).toEqual(Array(5).fill("503 later 60"));
  office.isHeld = false;
  for (let n = 0; n < 5; n++)
    expect(await office.post(address())).toBe("202 taken");
});

it("says later to everyone, and why to us, when the proxy does not say who asks", async () => {
  const office = setUp();
  for (const from of [null, "", "unknown", "192.0.2.1, "])
    expect([from, await office.post(address(), from)]).toEqual([
      from,
      "503 later 60",
    ]);
  expect(office.asked).toEqual([]);
  expect(office.errors).toEqual(Array(4).fill("NoClientAddress"));
});

it("counts an IPv4 address alone and an IPv6 address by its /64", () => {
  for (const [ip, network] of [
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2"],
    ["2001:DB8:1:2::9", "2001:db8:1:2"],
    ["2001:db8::1", "2001:db8:0:0"],
    ["2001:db8:0:0:1::", "2001:db8:0:0"],
    ["::1", "0:0:0:0"],
    ["fe80::1%eth0", null],
    ["192.0.2.1:443", null],
    ["192.0.2.999", null],
  ])
    expect([ip, networkOf(ip!)]).toEqual([ip, network]);
});

it("keeps no counter longer than 10 minutes", async () => {
  const office = setUp();
  office.answer = { is: "bad" };
  for (let n = 0; n < 3; n++) await office.post(address());
  // Three addresses, one server, its strikes.
  expect(office.wake.counters).toBe(5);
  office.now += 10 * MINUTE;
  office.wake.sweep();
  expect(office.wake.counters).toBe(0);
});

it("has at most 50,000 counters, and a flood closes the door for nobody", () => {
  const bucket = new Bucket(2, MINUTE);
  for (let n = 0; n < 50_000; n++) bucket.take(`${n}`, 0);
  for (const name of ["0", "2"])
    expect([bucket.take(name, 0), bucket.take(name, 0)]).toEqual([0, MINUTE]);
  expect([bucket.take("new", 0), bucket.size]).toEqual([0, 50_000]);
  // The one used longest ago went, and only that one.
  for (const name of ["0", "2"]) expect(bucket.take(name, 0)).toBe(MINUTE);
  expect([bucket.take("1", 0), bucket.take("1", 0)]).toEqual([0, 0]);
  expect(bucket.size).toBe(50_000);
});
