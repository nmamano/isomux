// The wake-up server for iPhone notifications (README.md).
//   bun wake-server/server.ts <folder of the keys> <address:port> <address:port>
// The first port is for the proxy, the second for the machine only: how it does.
// The folder has apple.p8, apple.json ({ keyId, teamId, topic }, and "isTest": true for
// Apple's test service) and address-<number>.pem for each key of the wake addresses.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addressKey, type AddressKey } from "./address.ts";
import { Apple } from "./apple.ts";
import { later, MOST_BYTES, Wake } from "./wake.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** No phone has it. Apple says so only when our key is good. */
const NO_PHONE = "0".repeat(64);

export function readKeys(folder: string) {
  const {
    keyId = "",
    teamId = "",
    topic = "",
    isTest = false,
  } = JSON.parse(readFileSync(join(folder, "apple.json"), "utf8")) as {
    keyId?: string;
    teamId?: string;
    topic?: string;
    isTest?: boolean;
  };
  if (![keyId, teamId].every((id) => /^[A-Z0-9]{10}$/.test(id)))
    throw new Error("apple.json needs keyId and teamId");
  // The id of the one app that this server wakes.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(topic))
    throw new Error("apple.json needs topic");
  const keys = new Map<string, AddressKey>();
  for (const file of readdirSync(folder)) {
    const number = /^address-([1-9][0-9]{0,2})\.pem$/.exec(file)?.[1];
    if (number)
      keys.set(number, addressKey(readFileSync(join(folder, file), "utf8")));
  }
  if (keys.size === 0) throw new Error("no address-<number>.pem");
  return {
    keys,
    apple: {
      origin: isTest
        ? "https://api.sandbox.push.apple.com"
        : "https://api.push.apple.com",
      topic,
      keyId,
      teamId,
      key: readFileSync(join(folder, "apple.p8"), "utf8"),
    },
  };
}

/** Says each error once an hour, and nothing of a request. */
export function makeErrorLog(
  say: (line: string) => void,
  now: () => number = Date.now,
) {
  const said = new Map<string, number>();
  return (reason: string) => {
    if (now() - (said.get(reason) ?? -HOUR) < HOUR) return;
    said.set(reason, now());
    say(`error: ${reason}`);
  };
}

const at = (text: string) => ({
  hostname: text.slice(0, text.lastIndexOf(":")),
  port: Number(text.slice(text.lastIndexOf(":") + 1)),
});

function main([folder, front, machine]: string[]) {
  const { keys, apple: settings } = readKeys(folder);
  const onError = makeErrorLog(console.log);
  const apple = new Apple({ ...settings, onError });
  const wake = new Wake({ keys, push: (phone) => apple.push(phone), onError });
  const server = Bun.serve({
    ...at(front),
    maxRequestBodySize: MOST_BYTES,
    fetch: (req) => wake.fetch(req),
    // Bun would show the error in the answer.
    error() {
      onError("Fault");
      return later(503, MINUTE);
    },
  });
  const since = new Date().toISOString();
  const status = Bun.serve({
    ...at(machine),
    fetch: () =>
      Response.json({
        apple: { ...apple.state, at: new Date(apple.state.at).toISOString() },
        since,
        totals: wake.totals,
      }),
  });

  let day = { at: Date.now(), totals: { ...wake.totals } };
  setInterval(() => {
    wake.sweep();
    // The first one a minute after the start, so a restart loop signs in nowhere.
    if (apple.state.is === "starting" || Date.now() - apple.state.at >= HOUR)
      void apple.push(NO_PHONE);
    if (Date.now() - day.at < 24 * HOUR) return;
    const names = Object.keys(wake.totals) as (keyof typeof wake.totals)[];
    const parts = names.map(
      (name) => `${name} ${wake.totals[name] - day.totals[name]}`,
    );
    console.log(`24 hours: ${parts.join(", ")}`);
    day = { at: Date.now(), totals: { ...wake.totals } };
  }, MINUTE);

  // As process 1 of a container, Bun ends only by itself.
  process.on("SIGTERM", () => {
    const end = () => process.exit(0);
    setTimeout(end, 8000);
    void Promise.all([server.stop(), apple.close(), status.stop()]).then(end);
  });
  console.log(`started, keys ${[...keys.keys()].join(", ")}`);
}

if (import.meta.main) main(process.argv.slice(2));
