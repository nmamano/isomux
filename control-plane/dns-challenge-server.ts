import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { redactValues } from "./report.ts";

/** Sets or removes one challenge TXT record. */
export type ChallengeHook = (
  verb: "present" | "cleanup",
  fqdn: string,
  value: string,
) => Promise<void>;

export interface ChallengeServer {
  url: string;
  username: string;
  password: string;
  /** Waits for the hook calls in flight, then closes the port. */
  stop(): Promise<void>;
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The HTTP end of lego's `httpreq` DNS provider, on loopback, for one lego run.
 *
 * Any local process can reach the port, so each server has a password of its
 * own. A hook error goes back as the body: lego prints it, and that is how the
 * cause reaches the operator's log.
 */
export function startChallengeServer(
  hook: ChallengeHook,
  secretValues: readonly string[] = [],
): ChallengeServer {
  const username = "lego";
  const password = randomBytes(32).toString("hex");
  const wanted = digest(
    `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
  );
  const inFlight = new Set<Promise<Response>>();
  let stopping = false;

  const answer = async (request: Request): Promise<Response> => {
    const sent = digest(request.headers.get("authorization") ?? "");
    if (!timingSafeEqual(sent, wanted))
      return new Response("unauthorized", { status: 401 });
    const path = new URL(request.url).pathname;
    if (
      request.method !== "POST" ||
      (path !== "/present" && path !== "/cleanup")
    )
      return new Response("not found", { status: 404 });
    const body = (await request.json().catch(() => null)) as {
      fqdn?: unknown;
      value?: unknown;
    } | null;
    const fqdn = body?.fqdn;
    const value = body?.value;
    if (
      typeof fqdn !== "string" ||
      typeof value !== "string" ||
      !fqdn ||
      !value
    )
      return new Response("bad request", { status: 400 });
    // A request that was still being read when stop() began must not write.
    if (stopping) return new Response("stopping", { status: 503 });
    try {
      await hook(path === "/present" ? "present" : "cleanup", fqdn, value);
      return new Response("ok");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return new Response(redactValues(message, secretValues), { status: 500 });
    }
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Longer than lego waits for an answer (30 s).
    idleTimeout: 60,
    fetch(request) {
      const pending = answer(request).finally(() => inFlight.delete(pending));
      inFlight.add(pending);
      return pending;
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    username,
    password,
    async stop() {
      stopping = true;
      await Promise.allSettled(inFlight);
      await server.stop(true);
    },
  };
}
