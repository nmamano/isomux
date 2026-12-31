// Liveness as a probe ladder, not one boolean.
//
// Each rung fails differently - our DNS, their certificate, a dead service -
// and the distinction is what makes the support answer right. A box that is
// "down" because the A record has not propagated needs a completely different
// response from one whose office is not serving.
//
// /readyz is unauthenticated and rate-limited at 30/min per caller, so a poll
// every few seconds during provisioning is well inside budget.

import * as dns from "node:dns/promises";
import * as net from "node:net";

export type Rung =
  "dns" | "wrong-box" | "tcp" | "tls" | "readyz" | "ok" | "locked";

/**
 * Three consecutive failures before we call an office unreachable (design:
 * "Three strikes before we call it unreachable"). One failed probe is a flap -
 * a DNS hiccup here, a dropped SYN there - and telling a customer their office
 * is down on the strength of one is how a dashboard trains people to ignore it.
 */
export const LIVENESS_STRIKES = 3;

/** The reason text of a liveness attention row, whose source id is empty.
 * Matched on to find the row again, so it is a constant. It is here and not in
 * liveness-watch.ts, which the web app may not reach. */
export const LIVENESS_REASON = "the office failed its liveness checks";

/** How often a live office is probed. /readyz is rate-limited at 30/min per
 * caller, so this is two orders of magnitude inside budget, and it is fast
 * enough that a reboot's dip and recovery are both visible on the dashboard. */
export const LIVENESS_INTERVAL_MS = 60_000;

/** How long after the prober's own control probe failed a failed reading is
 * still blamed on the prober. Under packet loss the control passes in the gaps
 * while offices fail (2026-10-25). Three intervals, not one: a held reading
 * moves the office's next check one interval on, so with a single office a
 * one-interval hold would never apply. */
export const PROBER_OUTAGE_HOLD_MS = LIVENESS_STRIKES * LIVENESS_INTERVAL_MS;

/** How long one prober may hold the right to check an office. Longer than any
 * single probe can take (DNS + connect + fetch are each bounded well under
 * this), so a crashed prober's claim expires rather than stalling the ladder. */
export const LIVENESS_CLAIM_MS = 5 * 60_000;

/**
 * The strike count after a result. Consecutive is the whole point: any `ok`
 * resets to zero, so three strikes means three failures in a row rather than
 * three failures ever.
 */
export function strikesAfter(previous: number, rung: Rung): number {
  return isServing(rung) ? 0 : previous + 1;
}

/** A locked office (its owner stopped it on purpose, task cdd7883d) is
 * serving: its /readyz answers 200 "locked". A state, not a failure. */
export function isServing(rung: Rung): boolean {
  return rung === "ok" || rung === "locked";
}

/** The /readyz body of a locked office (server/lockdown.ts LOCKED_READY_BODY). */
const LOCKED_READY_BODY = "locked";

export interface LivenessResult {
  /** The furthest rung reached. "ok" means every rung passed. */
  rung: Rung;
  detail: string;
  ipv4?: string;
}

export interface LivenessDeps {
  lookup?: (host: string) => Promise<string>;
  connect?: (host: string, port: number, timeoutMs: number) => Promise<void>;
  /** Only the call shape is needed, not fetch's static surface. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Known-good hosts outside our infrastructure, from two operators. When an
 * office fails, the prober checks these: if none answers, the failure is the
 * prober's own network, not the office.
 */
export const CONTROL_HOSTS = ["one.one.one.one", "dns.google"] as const;

export interface ControlResult {
  ok: boolean;
  detail: string;
}

/**
 * Can the prober reach the outside world? ok when ANY control host resolves,
 * accepts on 443 and answers an HTTPS request, all within `timeoutMs`. Any
 * HTTP status counts. The HTTPS exchange is what makes the control as deep as
 * an office probe: under packet loss one TCP connect still passes while a TLS
 * handshake fails (2026-10-25).
 */
export async function probeControl(
  deps: Pick<LivenessDeps, "lookup" | "connect" | "fetchImpl"> = {},
  hosts: readonly string[] = CONTROL_HOSTS,
  timeoutMs = 5_000,
): Promise<ControlResult> {
  const lookup =
    deps.lookup ??
    (async (h: string) => (await dns.lookup(h, { family: 4 })).address);
  const connect = deps.connect ?? tcpConnect;
  const fetchImpl = deps.fetchImpl ?? fetch;
  // dns.lookup has no timeout of its own, and a broken resolver is exactly
  // when this runs, so one deadline covers the lookup, the connect and the
  // request. The abort stops a request still running when the deadline wins.
  const reach = async (host: string): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    try {
      await Promise.race([
        (async () => {
          await lookup(host);
          await connect(host, 443, timeoutMs);
          const res = await fetchImpl(`https://${host}/`, {
            redirect: "manual",
            signal: abort.signal,
          });
          // Only the answer matters; release the connection without
          // waiting on it.
          res.body?.cancel().catch(() => {});
        })(),
        deadline,
      ]);
      return null;
    } catch (err) {
      return `${host}: ${messageOf(err)}`;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  };
  const failures = await Promise.all(hosts.map(reach));
  const failed = failures.filter((f): f is string => f !== null);
  return failed.length < hosts.length
    ? { ok: true, detail: "a control host is reachable" }
    : { ok: false, detail: failed.join("; ") };
}

function tcpConnect(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const done = (err?: Error) => {
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => done(new Error("timed out")));
    socket.once("connect", () => done());
    socket.once("error", (err) => done(err));
  });
}

/**
 * Walk the ladder for `host`, and refuse to bless a box that is not ours.
 *
 * `expectIpv4` is not optional. `*.test.isomux.app` already resolves
 * via a wildcard, and a stale or wildcard A record plus a healthy office
 * somewhere else is enough for every rung below to pass against a machine we
 * did not build. Acceptance has to mean "this box", so the resolved address is
 * checked against the instance's own address before anything else counts, and
 * a missing address is refused before the lookup.
 */
export async function probeLiveness(
  host: string,
  deps: LivenessDeps = {},
  expectIpv4: string | null | undefined,
): Promise<LivenessResult> {
  const lookup =
    deps.lookup ??
    (async (h: string) => (await dns.lookup(h, { family: 4 })).address);
  const connect = deps.connect ?? tcpConnect;
  const fetchImpl = deps.fetchImpl ?? fetch;

  if (!expectIpv4) {
    return {
      rung: "wrong-box",
      detail:
        `${host} has no recorded IPv4, so a wildcard or stale record ` +
        `cannot be told apart from this instance.`,
    };
  }

  let ipv4: string;
  try {
    ipv4 = await lookup(host);
  } catch (err) {
    return { rung: "dns", detail: `name does not resolve: ${messageOf(err)}` };
  }

  if (ipv4 !== expectIpv4) {
    return {
      rung: "wrong-box",
      detail:
        `${host} resolves to ${ipv4}, not this instance's ${expectIpv4}. ` +
        `A wildcard or stale record can point at a healthy office that is not ours, ` +
        `so nothing below this rung is allowed to count.`,
      ipv4,
    };
  }

  try {
    await connect(host, 443, 10_000);
  } catch (err) {
    return {
      rung: "tcp",
      detail: `443 does not accept: ${messageOf(err)}`,
      ipv4,
    };
  }

  let res: Response;
  try {
    // The box answers this request, so a redirect would send our GET wherever
    // its owner chose; any non-200, 3xx included, is the readyz rung.
    res = await fetchImpl(`https://${host}/readyz`, {
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    // A TLS failure lands here, and during provisioning it usually means Caddy
    // has not obtained a certificate yet - which is expected until the A record
    // exists, because HTTP-01 cannot complete without it.
    return {
      rung: "tls",
      detail: `TLS did not complete: ${messageOf(err)}`,
      ipv4,
    };
  }

  if (res.status !== 200) {
    res.body?.cancel().catch(() => {});
    return {
      rung: "readyz",
      detail: `/readyz returned HTTP ${res.status}`,
      ipv4,
    };
  }
  let body = "";
  try {
    body = (await res.text()).trim();
  } catch {
    // A body that does not arrive reads as an office that answered ready.
  }
  if (body === LOCKED_READY_BODY)
    return {
      rung: "locked",
      detail: "the office is locked by its owner",
      ipv4,
    };
  return { rung: "ok", detail: "office is serving", ipv4 };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
