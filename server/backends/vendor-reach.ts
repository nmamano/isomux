// Whether an engine vendor's host answers from this office (task 7fb543c9).
// Codex fetches its model list from chatgpt.com and Claude Code on a gateway
// route calls api.anthropic.com at start; where a firewall drops those
// hosts, each new chat waits for the engine's timeouts. A launch asks here
// first and, when the host is blocked, starts the engine without that call.
// No imports from config: the test preload installs a no-network instance.

// How a host met the last probe: any HTTP response; a network error before
// the timeout (connection refused, a proxy that refuses the CONNECT, no DNS
// answer); or no answer within the timeout.
export type Reach = "answered" | "refused" | "silent";

export interface VendorReach {
  // The host's last result (fresh, or stale with a refresh started). With no
  // result yet: "silent" once the first probe has run waitMs without an
  // answer, otherwise "answered". Starts a probe when none is fresh.
  reachNow(host: string): Reach;
  // As reachNow, but with no result yet it waits up to waitMs for the first
  // probe, then gives "silent".
  reach(host: string): Promise<Reach>;
}

export interface VendorReachOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  // How long a result is used without a new probe.
  freshMs?: number;
  // How long a launch waits for the first probe of a host.
  waitMs?: number;
  // How long one probe waits for an answer.
  timeoutMs?: number;
}

// The probe is a HEAD to the host's root with no headers of ours: no
// credentials and no office data. It goes out through the server's own
// egress (Bun's fetch reads HTTPS_PROXY and NO_PROXY), which is the engines'
// egress too: they inherit the server's environment, and the secret proxy
// they may use chains the server's HTTPS_PROXY. A block page that a
// TLS-intercepting firewall sends is an HTTP answer, so it counts as
// "answered"; the engines then also fail fast there.
export function createVendorReach(opts: VendorReachOptions = {}): VendorReach {
  const fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  const freshMs = opts.freshMs ?? 10 * 60_000;
  const waitMs = opts.waitMs ?? 1500;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const results = new Map<string, { reach: Reach; at: number }>();
  const probes = new Map<string, { done: Promise<Reach>; startedAt: number }>();

  function probe(host: string): { done: Promise<Reach>; startedAt: number } {
    const running = probes.get(host);
    if (running) return running;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const done = (async (): Promise<Reach> => {
      try {
        await fetchFn(`https://${host}/`, {
          method: "HEAD",
          redirect: "manual",
          signal: controller.signal,
        });
        return "answered";
      } catch {
        return controller.signal.aborted ? "silent" : "refused";
      }
    })().then((reach) => {
      clearTimeout(timer);
      results.set(host, { reach, at: now() });
      probes.delete(host);
      return reach;
    });
    const entry = { done, startedAt: now() };
    probes.set(host, entry);
    return entry;
  }

  // The result to use now, or null when the host has none yet. A stale
  // result starts a refresh.
  function known(host: string): Reach | null {
    const last = results.get(host);
    if (!last) return null;
    if (now() - last.at >= freshMs) probe(host);
    return last.reach;
  }

  return {
    reachNow(host) {
      const last = known(host);
      if (last !== null) return last;
      return now() - probe(host).startedAt >= waitMs ? "silent" : "answered";
    },
    async reach(host) {
      const last = known(host);
      if (last !== null) return last;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<Reach>((resolve) => {
        timer = setTimeout(() => resolve("silent"), waitMs);
      });
      try {
        return await Promise.race([probe(host).done, waited]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

let current: VendorReach | null = null;

// The office instance, made at first use. Call sites read it at each launch.
export function vendorReach(): VendorReach {
  return (current ??= createVendorReach());
}

// Tests and the test preload install their own instance.
export function setVendorReach(reach: VendorReach): void {
  current = reach;
}
