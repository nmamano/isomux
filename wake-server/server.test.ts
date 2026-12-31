import { generateKeyPairSync } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, expect, it } from "bun:test";
import { fakeApple, type FakeApple } from "./fake-apple.ts";
import { sealAddress } from "./seal.ts";
import { makeErrorLog } from "./server.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const run = mkdtempSync(join(tmpdir(), "isomux-wake-"));
afterAll(() => rmSync(run, { recursive: true, force: true }));

const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const publicKey = pair.publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-65);
const keys = join(run, "keys");
mkdirSync(keys);
writeFileSync(
  join(keys, "address-3.pem"),
  pair.privateKey.export({ type: "pkcs8", format: "pem" }),
);
writeFileSync(
  join(keys, "apple.p8"),
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }),
);
writeFileSync(
  join(keys, "apple.json"),
  JSON.stringify({
    keyId: "KEYKEYKEY1",
    teamId: "TEAMTEAM01",
    topic: "com.example.app",
  }),
);

// Only what the image has: a file that the Dockerfile forgets is missing here too.
const image = join(run, "app");
const dockerfile = readFileSync(join(import.meta.dir, "Dockerfile"), "utf8");
const copied = [
  ...dockerfile.matchAll(/^COPY (.+) \.\/wake-server\/$/gm),
].flatMap(([, files]) => files.split(" "));
for (const file of copied) {
  mkdirSync(dirname(join(image, file)), { recursive: true });
  copyFileSync(join(import.meta.dir, "..", file), join(image, file));
}
// The build leaves out what this file does not name.
const allowed = readFileSync(
  join(import.meta.dir, "Dockerfile.dockerignore"),
  "utf8",
);

// Apple's place, and with SPEED a clock whose days are short.
const preload = join(run, "preload.ts");
writeFileSync(
  preload,
  `import http2 from "node:http2";
const connect = http2.connect;
http2.connect = (origin, ...rest) => {
  if (origin !== "https://api.push.apple.com") throw new Error(origin);
  return connect(process.env.FAKE_APPLE, ...rest);
};
const speed = Number(process.env.SPEED);
if (speed > 1) {
  const { now } = Date;
  const start = now();
  Date.now = () => start + (now() - start) * speed;
  const every = globalThis.setInterval;
  globalThis.setInterval = (work, ms) => every(work, ms / speed);
}
`,
);

let fake: FakeApple | undefined;
let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
afterEach(async () => {
  child?.kill("SIGKILL");
  await child?.exited;
  await fake?.stop();
  child = fake = undefined;
});

function freePort(): number {
  const one = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const { port } = one;
  void one.stop(true);
  return port!;
}

async function start(speed = 1) {
  const apple = (fake = await fakeApple());
  const [front, machine] = [freePort(), freePort()];
  const server = (child = Bun.spawn(
    [
      process.execPath,
      ...["--preload", preload, "wake-server/server.ts", keys],
      ...[`127.0.0.1:${front}`, `127.0.0.1:${machine}`],
    ],
    {
      cwd: image,
      env: { FAKE_APPLE: apple.origin, SPEED: String(speed), HOME: run },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  ));
  let log = "";
  const read = (async () => {
    for await (const part of server.stdout) log += Buffer.from(part).toString();
  })();
  for (let n = 0; n < 300 && !log.includes("started"); n++) await Bun.sleep(10);
  if (!log.includes("started"))
    throw new Error(`no start: ${await new Response(server.stderr).text()}`);
  return {
    apple,
    server,
    read,
    log: () => log,
    state: async () =>
      (await (await fetch(`http://127.0.0.1:${machine}/`)).json()) as {
        apple: { is: string };
        totals: Record<string, number>;
      },
    post: (body: string) =>
      fetch(`http://127.0.0.1:${front}/v1/wake`, {
        method: "POST",
        body,
        headers: { "x-forwarded-for": "192.0.2.77" },
      }),
  };
}

const said = (res: Response) => [res.status, res.headers.get("isomux-wake")];

it("runs from the files of its image, tells nobody what it was asked, and ends with its last answer", async () => {
  expect(copied.map((file) => basename(file))).toContain("server.ts");
  expect([...(allowed.match(/^!.+$/gm) ?? [])].sort()).toEqual(
    copied.map((file) => `!${file}`).sort(),
  );

  const { apple, server, read, log, state, post } = await start();
  const phone = "c0ffee".repeat(10);
  const today = Math.floor(Date.now() / DAY);
  const seal = () =>
    sealAddress(publicKey, "3", { phone, lastDay: today + 35 });
  const secrets = [phone, "192.0.2.77", "192.0.2"];
  const post3 = async (reason?: string, status = 200) => {
    apple.answer = () => ({ status, reason });
    const address = seal();
    secrets.push(address.slice(2));
    const res = await post(address);
    return [...said(res), await res.text()];
  };
  expect(await post3()).toEqual([202, "taken", ""]);
  expect(await post3("Unregistered", 410)).toEqual([410, "dead", ""]);
  expect(await post3("BadDeviceToken", 400)).toEqual([400, "bad", ""]);
  expect(await post3("InvalidProviderToken", 403)).toEqual([503, "later", ""]);
  // Bun refuses it before our code: with no header of ours, an office waits.
  expect(said(await post("x".repeat(1025)))).toEqual([413, null]);

  const page = await state();
  expect(page).toEqual({
    apple: {
      is: "key refused",
      reason: "InvalidProviderToken",
      at: expect.any(String),
    },
    since: expect.any(String),
    totals: { taken: 1, limited: 0, dead: 1, bad: 1, errors: 1 },
  } as never);

  // A restart loses no answer.
  let answer = () => {};
  apple.answer = () =>
    new Promise((done) => (answer = () => done({ status: 200 })));
  const last = post(seal());
  for (let n = 0; n < 200 && apple.pushes.length < 5; n++) await Bun.sleep(5);
  expect(apple.pushes).toHaveLength(5);
  server.kill("SIGTERM");
  await Bun.sleep(100);
  answer();
  expect(said(await last)).toEqual([202, "taken"]);
  expect(await server.exited).toBe(0);

  expect(
    new Set(apple.pushes.map(({ headers }) => headers["apns-topic"])),
  ).toEqual(new Set(["com.example.app"]));

  await read;
  const all =
    log() + (await new Response(server.stderr).text()) + JSON.stringify(page);
  expect(log().trim().split("\n")).toEqual([
    "started, keys 3",
    "error: InvalidProviderToken",
  ]);
  expect(secrets.filter((secret) => all.includes(secret))).toEqual([]);
});

it("asks Apple itself once in a quiet hour, and says the totals once a day", async () => {
  // A day in 1.2 seconds.
  const { apple, log, state } = await start(DAY / 1200);
  const NO_PHONE = `/3/device/${"0".repeat(64)}`;
  apple.answer = () => ({ status: 400, reason: "BadDeviceToken" });
  const days = () => log().trim().split("\n").slice(1);
  // Many pushes for each line: a slow computer can lose some days, but not all.
  const isDone = () =>
    days().length > 0 && apple.pushes.length > 4 * days().length;
  for (let n = 0; n < 350 && !isDone(); n++) await Bun.sleep(10);
  expect(isDone()).toBe(true);
  const lines = days();
  expect(new Set(lines)).toEqual(
    new Set(["24 hours: taken 0, limited 0, dead 0, bad 0, errors 0"]),
  );
  expect(new Set(apple.pushes.map(({ headers }) => headers[":path"]))).toEqual(
    new Set([NO_PHONE]),
  );
  // One a minute until the first answer, which takes some of these short minutes, then
  // one an hour. Each minute, it would be 1440 a day.
  expect(apple.pushes.length).toBeLessThan(300 * lines.length);
  expect((await state()).apple.is).toBe("ok");
});

it("says each error once an hour", () => {
  const lines: string[] = [];
  let now = 5 * DAY;
  const log = makeErrorLog(
    (line) => lines.push(line),
    () => now,
  );
  log("NoAnswer");
  log("NoAnswer");
  log("Status500");
  now += HOUR - 1;
  log("NoAnswer");
  now += 1;
  log("NoAnswer");
  expect(lines).toEqual([
    "error: NoAnswer",
    "error: Status500",
    "error: NoAnswer",
  ]);
});
