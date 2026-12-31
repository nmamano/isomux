// Starts the relay: bun push-relay/main.ts <config file>. README.md.
import { createApple } from "./apple.ts";
import { ConfigError, loadConfig, type Config } from "./config.ts";
import { createGoogle } from "./google.ts";
import { createLog } from "./log.ts";
import { createRelay } from "./relay.ts";
import { createSealer } from "./seal.ts";

// An office waits 10 s for its answer (server/web-push-delivery.ts) and must
// get ours before that.
const SEND_TIMEOUT_MS = 8_000;
// Room for a send that started just before the stop.
const STOP_TIMEOUT_MS = SEND_TIMEOUT_MS + 1_000;
// Above every limit of relay.ts, which answers for itself.
const MAX_BODY_BYTES = 64 * 1024;

const now = () => Date.now();
const log = createLog({
  now,
  write: (line) => console.log(`[push-relay] ${line}`),
});

function config(): Config {
  const path = process.argv[2];
  try {
    if (!path) throw new ConfigError("usage: main.ts <config file>");
    return loadConfig(path);
  } catch (error) {
    // Another error's text can hold a key.
    log(error instanceof ConfigError ? error.message : "cannot start");
    process.exit(1);
  }
}

// Bun would print the error, and its text can hold a phone's address.
for (const event of ["uncaughtException", "unhandledRejection"])
  process.on(event, () => {
    log(`stopped: ${event}`);
    process.exit(1);
  });

const { origin, host, port, clientIpHeader, sealKeys, apple, google } =
  config();
const common = { timeoutMs: SEND_TIMEOUT_MS, now, log };
const services = {
  ios: createApple({ ...apple, ...common }),
  android: createGoogle({ ...google, ...common }),
};
const relay = createRelay({
  origin,
  clientIpHeader,
  sealer: createSealer(sealKeys),
  services,
  now,
  log,
});

function listen() {
  try {
    return Bun.serve({
      hostname: host,
      port,
      development: false,
      maxRequestBodySize: MAX_BODY_BYTES,
      // Bun's 10 s would leave a send of 8 s too little room.
      idleTimeout: 30,
      fetch: (request, bun) =>
        relay.fetch(request, bun.requestIP(request)?.address ?? ""),
      error() {
        log("a request failed");
        return new Response(null, { status: 503 });
      },
    });
  } catch {
    log("host, port: cannot listen there. Is the port in use?");
    process.exit(1);
  }
}

const server = listen();
log(`started on port ${server.port}`);

let stopping: Promise<void> | null = null;
async function finishRequests(): Promise<void> {
  // The running requests first: they need the connections.
  await server.stop();
  await Promise.all([services.ios.close(), services.android.close()]);
}
async function stop(): Promise<void> {
  // A client that sent half a request would hold us longer. The exit ends it.
  await Promise.race([finishRequests(), Bun.sleep(STOP_TIMEOUT_MS)]);
  log("stopped");
  process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => void (stopping ??= stop()));
